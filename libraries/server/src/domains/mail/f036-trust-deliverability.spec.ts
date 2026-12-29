import { createHmac, createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { BadRequestException, ForbiddenException, Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUDIT_ACTIONS } from "@credify/helpers";
import { hashSuppressedEmail } from "../../database/repositories/email-suppression.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { MetricsService } from "../../observability/metrics.service.js";
import { createCredifyLogger } from "../../observability/structured-logger.service.js";
import {
  CloudflareTurnstileProvider,
  NoopCaptchaProvider,
  assertCaptchaVerified,
} from "../../providers/auth/captcha-verifier.port.js";
import { EmailProviderManager } from "../../providers/mail/email-provider.manager.js";
import { EmailService } from "../../providers/mail/email.service.js";
import { EmailVerificationGateService } from "../auth/email-verification-gate.service.js";
import { RateLimiterService } from "../auth/rate-limiter.service.js";
import { B2bCredentialsService } from "../b2b/b2b-credentials.service.js";
import { PlanLimitExceededException } from "../billing/plan-limit-exceeded.exception.js";
import { SafetyLimitExceededException } from "../billing/safety-limit-exceeded.exception.js";
import { OrgDomainVerificationService } from "../domains/org-domain-verification.service.js";
import { OrgEmailService } from "../domains/org-email.service.js";
import {
  EmailVelocityRampExceededError,
  EmailVelocityRampService,
} from "./email-velocity-ramp.service.js";
import { MailWebhooksService, buildSnsCanonicalStringToSign } from "./mail-webhooks.service.js";

// --- Minimal Pure-Node DER/PEM Self-Signed X.509 v3 Cert Generator (zero openssl binary dependency) ---
function encodeDerLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let remaining = len;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeDerLength(content.length), content]);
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

function createSelfSignedRsaCert(
  notBefore: Date,
  notAfter: Date,
): {
  privateKey: KeyObject;
  certPem: string;
} {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;

  // sha256WithRSAEncryption: 1.2.840.113549.1.1.11
  const algId = derSequence([derOid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00])]);
  // CN=sns.us-east-1.amazonaws.com (2.5.4.3)
  const dn = derSequence([
    derSet([
      derSequence([
        derOid("2.5.4.3"),
        derTag(0x0c, Buffer.from("sns.us-east-1.amazonaws.com", "utf8")),
      ]),
    ]),
  ]);

  const tbsCertificate = derSequence([
    derTag(0xa0, derInteger(Buffer.from([0x02]))), // v3
    derInteger(Buffer.from([0x01, 0x02, 0x03, 0x04])), // serial
    algId,
    dn, // issuer
    derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]), // validity
    dn, // subject
    spkiDer,
  ]);

  const signer = createSign("RSA-SHA256");
  signer.update(tbsCertificate);
  const signature = signer.sign(privateKey);

  const certDer = derSequence([tbsCertificate, algId, derBitString(signature)]);
  const b64 = certDer.toString("base64").replace(/(.{64})/g, "$1\n");
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
  return { privateKey, certPem };
}

function signSvixHeaders(
  secret: string,
  rawBody: string,
  opts?: { svixId?: string; timestamp?: number; extraSignaturePrefix?: string },
): Record<string, string> {
  const svixId = opts?.svixId ?? "msg_test_1";
  const timestamp = opts?.timestamp ?? Math.floor(Date.now() / 1000);
  const rawSecret = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const key = Buffer.from(rawSecret, "base64");
  const sig = createHmac("sha256", key)
    .update(`${svixId}.${timestamp}.${rawBody}`, "utf8")
    .digest("base64");
  return {
    "svix-id": svixId,
    "svix-timestamp": String(timestamp),
    "svix-signature": `${opts?.extraSignaturePrefix ?? ""}v1,${sig}`,
  };
}

describe("F036 Day-1 Trust, Email Verification, Turnstile & Deliverability Spine Unit Suite", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("OrgDomainVerificationService (AC-2)", () => {
    it("rejects freemail domains, verifies _credify-org-verify TXT records, hides pending tokens from read-only callers, and audits ORG_DOMAIN_VERIFIED", async () => {
      let stored = {
        id: "org_1",
        verifiedDomain: null as string | null,
        verifiedDomainSource: null as string | null,
        domainVerifiedAt: null as Date | null,
        pendingDomainVerificationHost: null as string | null,
        pendingDomainVerificationToken: null as string | null,
      };
      const orgRepo = {
        findDomainVerificationById: vi.fn(async () => ({ ...stored })),
        setPendingDomainVerification: vi.fn(async (_id: string, host: string, token: string) => {
          stored.pendingDomainVerificationHost = host;
          stored.pendingDomainVerificationToken = token;
        }),
        markDomainVerified: vi.fn(
          async (_id: string, domain: string, source: string, verifiedAt: Date) => {
            stored = {
              ...stored,
              verifiedDomain: domain,
              verifiedDomainSource: source,
              domainVerifiedAt: verifiedAt,
              pendingDomainVerificationHost: null,
              pendingDomainVerificationToken: null,
            };
            return { ...stored };
          },
        ),
      };
      const dnsLookup = {
        resolveCname: vi.fn(async () => []),
        resolveTxt: vi.fn(async () => [] as string[][]),
        lookupAll: vi.fn(async () => []),
      };
      const auditLog = { recordBestEffort: vi.fn(async () => undefined) };

      const service = new OrgDomainVerificationService(
        orgRepo as never,
        dnsLookup,
        auditLog as never,
      );

      // Freemail & freemail subdomain rejected
      await expect(service.initVerification("org_1", "gmail.com")).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.initVerification("org_1", "mail.proton.me")).rejects.toThrow(
        BadRequestException,
      );

      // Valid org domain generates distinct _credify-org-verify.<domain> TXT token
      const init = await service.initVerification("org_1", "Acme.EDU");
      expect(init.domain).toBe("acme.edu");
      expect(init.txtHost).toBe("_credify-org-verify.acme.edu");
      expect(init.txtValue).toMatch(/^credify-org-verify=[0-9a-f]{32}$/);

      // Read-only caller (canManage = false) must NOT see pendingDomain/txtHost/txtValue
      const readOnlyStatus = await service.getStatus("org_1", false);
      expect(readOnlyStatus.pendingDomain).toBeNull();
      expect(readOnlyStatus.txtHost).toBeNull();
      expect(readOnlyStatus.txtValue).toBeNull();

      // Manager caller (canManage = true) sees pending DNS TXT details
      const managerStatus = await service.getStatus("org_1", true);
      expect(managerStatus.pendingDomain).toBe("acme.edu");
      expect(managerStatus.txtHost).toBe("_credify-org-verify.acme.edu");
      expect(managerStatus.txtValue).toBe(init.txtValue);

      // Multi-chunk DNS TXT match succeeds and emits ORG_DOMAIN_VERIFIED audit log
      const splitIndex = 12;
      dnsLookup.resolveTxt.mockResolvedValueOnce([
        [init.txtValue.slice(0, splitIndex), init.txtValue.slice(splitIndex)],
      ]);

      const verified = await service.verifyDomain("org_1");
      expect(dnsLookup.resolveTxt).toHaveBeenCalledWith("_credify-org-verify.acme.edu");
      expect(verified.verifiedDomain).toBe("acme.edu");
      expect(verified.verifiedDomainSource).toBe("dns_txt");
      expect(verified.pendingDomain).toBeNull();
      expect(verified.txtValue).toBeNull();
      expect(auditLog.recordBestEffort).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: "org_1",
          action: AUDIT_ACTIONS.ORG_DOMAIN_VERIFIED,
          metadata: expect.objectContaining({ verifiedDomain: "acme.edu", source: "dns_txt" }),
        }),
      );
    });
  });

  describe("EmailVerificationGateService (AC-3)", () => {
    it("enforces all 6 live-email vectors for unverified users while permitting self-preview (5/hr) and TEST mode", async () => {
      const rateLimiter = new RateLimiterService();
      const gate = new EmailVerificationGateService(rateLimiter);
      const unverified = {
        id: "usr_unverified_1",
        email: "founder@acme.edu",
        emailVerifiedAt: null,
      };
      const verified = {
        id: "usr_verified_1",
        email: "founder@acme.edu",
        emailVerifiedAt: new Date("2026-12-01T00:00:00.000Z"),
      };

      // Vector 1: External live single email blocked; own-email preview allowed up to 5/hr
      await expect(
        gate.assertCanSendLiveSingleCredentialEmail(unverified, "external@other.edu"),
      ).rejects.toThrow(ForbiddenException);

      for (let i = 0; i < 5; i++) {
        await expect(
          gate.assertCanSendLiveSingleCredentialEmail(unverified, "FOUNDER@acme.edu"),
        ).resolves.toBeUndefined();
      }
      await expect(
        gate.assertCanSendLiveSingleCredentialEmail(unverified, "founder@acme.edu"),
      ).rejects.toThrow(SafetyLimitExceededException);

      // Verified user is unrestricted
      await expect(
        gate.assertCanSendLiveSingleCredentialEmail(verified, "external@other.edu"),
      ).resolves.toBeUndefined();

      // Vector 2: Live batch with ANY sendRecipientEmail !== false (even self-email) blocked; isTest or sendRecipientEmail: false allowed
      expect(() =>
        gate.assertCanDispatchLiveBatchEmails(unverified, false, [{ sendRecipientEmail: true }]),
      ).toThrow(ForbiddenException);
      expect(() =>
        gate.assertCanDispatchLiveBatchEmails(unverified, false, [{ sendRecipientEmail: false }]),
      ).not.toThrow();
      expect(() =>
        gate.assertCanDispatchLiveBatchEmails(unverified, true, [{ sendRecipientEmail: true }]),
      ).not.toThrow();

      // Vector 3: Live roster dispatch blocked when any row sends email
      expect(() => gate.assertCanDispatchLiveRosterEmails(unverified, false, [{}])).toThrow(
        ForbiddenException,
      );
      expect(() => gate.assertCanDispatchLiveRosterEmails(unverified, true, [{}])).not.toThrow();

      // Vector 4: Org invites blocked
      expect(() => gate.assertCanSendOrgInvite(unverified)).toThrow(ForbiddenException);
      expect(() => gate.assertCanSendOrgInvite(verified)).not.toThrow();

      // Vector 5: LIVE API keys / MCP grants blocked; TEST allowed
      expect(() => gate.assertCanCreateLiveApiKeyOrMcpGrant(unverified, "LIVE")).toThrow(
        ForbiddenException,
      );
      expect(() => gate.assertCanCreateLiveApiKeyOrMcpGrant(unverified, "TEST")).not.toThrow();

      // Vector 6: Live-email LMS course rule blocked; test or no-email allowed
      expect(() => gate.assertCanSaveLiveEmailLmsRule(unverified, false, true)).toThrow(
        ForbiddenException,
      );
      expect(() => gate.assertCanSaveLiveEmailLmsRule(unverified, false, false)).not.toThrow();
      expect(() => gate.assertCanSaveLiveEmailLmsRule(unverified, true, true)).not.toThrow();

      await rateLimiter.onModuleDestroy();
    });
  });

  describe("CaptchaVerifierPort (AC-4)", () => {
    it("allows requests via NoopCaptchaProvider when unconfigured and fails closed via CloudflareTurnstileProvider", async () => {
      const noop = new NoopCaptchaProvider();
      await expect(assertCaptchaVerified(noop, undefined, "203.0.113.5")).resolves.toBeUndefined();

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        )
        .mockRejectedValueOnce(new Error("timeout"));

      process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
      const turnstile = new CloudflareTurnstileProvider();
      turnstile.setFetchForTesting(fetchMock as unknown as typeof fetch);

      // Missing token fails closed with 400 CAPTCHA_VERIFICATION_FAILED without hitting Cloudflare
      await expect(
        assertCaptchaVerified(turnstile, undefined, "203.0.113.5"),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: "CAPTCHA_VERIFICATION_FAILED" }),
      });
      expect(fetchMock).not.toHaveBeenCalled();

      // Valid token succeeds and sends remoteip
      await expect(
        assertCaptchaVerified(turnstile, "valid-turnstile-token", "203.0.113.5"),
      ).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const formBody = String(fetchMock.mock.calls[0]![1]?.body ?? "");
      expect(formBody).toContain("response=valid-turnstile-token");
      expect(formBody).toContain("remoteip=203.0.113.5");

      // Invalid token fails closed
      await expect(assertCaptchaVerified(turnstile, "bad-token", "203.0.113.5")).rejects.toThrow(
        BadRequestException,
      );

      // Network timeout fails closed
      await expect(
        assertCaptchaVerified(turnstile, "timeout-token", "203.0.113.5"),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("MailWebhooksService (AC-5)", () => {
    it("verifies Resend Svix base64 HMAC (with rotation & timestamp tolerance) and suppresses permanent bounces & complaints only", async () => {
      const upserted: Array<Record<string, unknown>> = [];
      const suppressionRepo = {
        upsertSuppression: vi.fn(async (input: Record<string, unknown>) => {
          upserted.push(input);
          return input;
        }),
      };
      const service = new MailWebhooksService(suppressionRepo as never);

      // Fail closed when RESEND_WEBHOOK_SECRET unset
      delete process.env.RESEND_WEBHOOK_SECRET;
      const unconfigured = await service.handleResendWebhook(Buffer.from("{}"), {});
      expect(unconfigured.httpStatus).toBe(503);

      const svixSecret = `whsec_${Buffer.from("unit-test-svix-hmac-key-32bytes!", "utf8").toString("base64")}`;
      process.env.RESEND_WEBHOOK_SECRET = svixSecret;

      // Invalid signature -> 401
      const permanentBouncePayload = JSON.stringify({
        type: "email.bounced",
        data: {
          email_id: "em_1",
          to: ["hardbounce@example.edu"],
          bounce: { type: "Permanent", message: "550 5.1.1 User unknown" },
        },
      });
      const wrongSvixSecret = `whsec_${Buffer.from("wrong-key", "utf8").toString("base64")}`;
      const badSig = await service.handleResendWebhook(
        Buffer.from(permanentBouncePayload),
        signSvixHeaders(wrongSvixSecret, permanentBouncePayload),
      );
      expect(badSig.httpStatus).toBe(401);
      expect(upserted).toHaveLength(0);

      // Expired timestamp (> 300s) -> 401
      const expired = await service.handleResendWebhook(
        Buffer.from(permanentBouncePayload),
        signSvixHeaders(svixSecret, permanentBouncePayload, {
          timestamp: Math.floor(Date.now() / 1000) - 600,
        }),
      );
      expect(expired.httpStatus).toBe(401);

      // Valid rotated signature + Permanent bounce -> 200 & suppressed + structured WARN log
      const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      try {
        const okBounce = await service.handleResendWebhook(
          Buffer.from(permanentBouncePayload),
          signSvixHeaders(svixSecret, permanentBouncePayload, {
            extraSignaturePrefix: "v1,invalidOldKeySig== ",
          }),
        );
        expect(okBounce.httpStatus).toBe(200);
        expect(upserted).toHaveLength(1);
        expect(upserted[0]).toMatchObject({
          email: "hardbounce@example.edu",
          reason: "HARD_BOUNCE",
          provider: "resend",
        });
        expect(warnSpy).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            event: "email.suppressed",
            errorCode: "EMAIL_SUPPRESSED",
            provider: "resend",
            reason: "HARD_BOUNCE",
            domainPreview: "example.edu",
          }),
        );
        expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("hardbounce@example.edu");

        // Transient soft bounce -> 200 & ignored (not suppressed, no EMAIL_SUPPRESSED log!)
        warnSpy.mockClear();
        const softBouncePayload = JSON.stringify({
          type: "email.bounced",
          data: {
            email_id: "em_2",
            to: ["softbounce@example.edu"],
            bounce: { type: "Transient", message: "451 Mailbox full" },
          },
        });
        const softRes = await service.handleResendWebhook(
          Buffer.from(softBouncePayload),
          signSvixHeaders(svixSecret, softBouncePayload),
        );
        expect(softRes.httpStatus).toBe(200);
        expect(upserted).toHaveLength(1);
        expect(warnSpy).not.toHaveBeenCalled();

        // Complaint -> 200 & suppressed + structured WARN log
        const complaintPayload = JSON.stringify({
          type: "email.complained",
          data: { email_id: "em_3", to: ["complained@example.edu"] },
        });
        const complaintRes = await service.handleResendWebhook(
          Buffer.from(complaintPayload),
          signSvixHeaders(svixSecret, complaintPayload),
        );
        expect(complaintRes.httpStatus).toBe(200);
        expect(upserted).toHaveLength(2);
        expect(upserted[1]).toMatchObject({
          email: "complained@example.edu",
          reason: "COMPLAINT",
          provider: "resend",
        });
        expect(warnSpy).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            event: "email.suppressed",
            errorCode: "EMAIL_SUPPRESSED",
            provider: "resend",
            reason: "COMPLAINT",
            domainPreview: "example.edu",
          }),
        );
        expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("complained@example.edu");
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("verifies AWS SES SNS RSA-SHA1/SHA256 signatures, enforces SigningCertURL & cert validity, confirms SubscriptionConfirmation post-verify, and suppresses Permanent bounces & complaints", async () => {
      const topicArn = "arn:aws:sns:us-east-1:123456789012:credify-ses-events";
      process.env.SES_SNS_TOPIC_ARN = topicArn;

      const validCert = createSelfSignedRsaCert(
        new Date(Date.now() - 60_000),
        new Date(Date.now() + 86_400_000),
      );
      const expiredCert = createSelfSignedRsaCert(
        new Date(Date.now() - 172_800_000),
        new Date(Date.now() - 86_400_000),
      );

      const certUrlValid =
        "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-valid.pem";
      const certUrlExpired =
        "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-expired.pem";
      const confirmedUrls: string[] = [];

      const ssrfHttp = {
        requestText: vi.fn(async (url: string) => {
          if (url === certUrlValid) {
            return { status: 200, body: validCert.certPem, contentType: "application/x-pem-file" };
          }
          if (url === certUrlExpired) {
            return {
              status: 200,
              body: expiredCert.certPem,
              contentType: "application/x-pem-file",
            };
          }
          confirmedUrls.push(url);
          return { status: 200, body: "<ConfirmSubscriptionResponse/>", contentType: "text/xml" };
        }),
      };
      const upserted: Array<Record<string, unknown>> = [];
      const suppressionRepo = {
        upsertSuppression: vi.fn(async (input: Record<string, unknown>) => {
          upserted.push(input);
          return input;
        }),
      };
      const service = new MailWebhooksService(suppressionRepo as never, ssrfHttp as never);

      // Path traversal SigningCertURL rejected before network fetch
      const traversalRes = await service.handleSesSnsWebhook(
        Buffer.from(
          JSON.stringify({
            Type: "Notification",
            MessageId: "m-0",
            TopicArn: topicArn,
            Message: "{}",
            Timestamp: new Date().toISOString(),
            SignatureVersion: "2",
            Signature: "AAAA",
            SigningCertURL: "https://sns.us-east-1.amazonaws.com/../evil.pem",
          }),
        ),
        undefined,
      );
      expect(traversalRes.httpStatus).toBe(401);
      expect(ssrfHttp.requestText).not.toHaveBeenCalled();

      // Helper to sign SNS envelope
      const signEnvelope = (
        envelope: Record<string, unknown>,
        key: KeyObject,
        version: "1" | "2",
      ) => {
        const canonical = buildSnsCanonicalStringToSign(envelope)!;
        const signer = createSign(version === "2" ? "RSA-SHA256" : "RSA-SHA1");
        signer.update(canonical, "utf8");
        return {
          ...envelope,
          SignatureVersion: version,
          Signature: signer.sign(key, "base64"),
        };
      };

      // SubscriptionConfirmation (RSA-SHA1 v1) confirms SubscribeURL strictly after signature check
      const subscribeUrl =
        "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=test&Token=tok123";
      const subEnv = signEnvelope(
        {
          Type: "SubscriptionConfirmation",
          MessageId: "m-sub-1",
          Token: "tok123",
          TopicArn: topicArn,
          Message: "You have chosen to subscribe to the topic.",
          SubscribeURL: subscribeUrl,
          Timestamp: new Date().toISOString(),
          SigningCertURL: certUrlValid,
        },
        validCert.privateKey,
        "1",
      );
      const subRes = await service.handleSesSnsWebhook(
        Buffer.from(JSON.stringify(subEnv)),
        undefined,
      );
      expect(subRes.httpStatus).toBe(200);
      expect(confirmedUrls).toEqual([subscribeUrl]);

      // Notification with Permanent Bounce + RSA-SHA256 v2 -> suppressed
      const bounceNotification = signEnvelope(
        {
          Type: "Notification",
          MessageId: "m-bounce-1",
          TopicArn: topicArn,
          Subject: "Amazon SES Email Event Notification",
          Message: JSON.stringify({
            notificationType: "Bounce",
            bounce: {
              bounceType: "Permanent",
              bouncedRecipients: [
                { emailAddress: "ses-bounce@example.edu", diagnosticCode: "550 5.1.1" },
              ],
            },
          }),
          Timestamp: new Date().toISOString(),
          SigningCertURL: certUrlValid,
        },
        validCert.privateKey,
        "2",
      );
      const sesStdoutLines: string[] = [];
      const sesCredifyLogger = createCredifyLogger("credify-backend", {
        format: "json",
        level: "warn",
        stdout: { write: (chunk) => sesStdoutLines.push(chunk) },
        stderr: { write: () => {} },
      });
      const complaintNotification = signEnvelope(
        {
          Type: "Notification",
          MessageId: "m-complaint-1",
          TopicArn: topicArn,
          Subject: "Amazon SES Email Event Notification",
          Message: JSON.stringify({
            notificationType: "Complaint",
            complaint: {
              complaintFeedbackType: "abuse",
              complainedRecipients: [
                { emailAddress: "ses-complaint@example.edu" },
                { emailAddress: "pii@example.edu (Alice Smith)" },
              ],
            },
          }),
          Timestamp: new Date().toISOString(),
          SigningCertURL: certUrlValid,
        },
        validCert.privateKey,
        "2",
      );

      Logger.overrideLogger(sesCredifyLogger);
      let bounceRes: Awaited<ReturnType<typeof service.handleSesSnsWebhook>>;
      let complaintRes: Awaited<ReturnType<typeof service.handleSesSnsWebhook>>;
      try {
        bounceRes = await service.handleSesSnsWebhook(
          Buffer.from(JSON.stringify(bounceNotification)),
          undefined,
        );
        complaintRes = await service.handleSesSnsWebhook(
          Buffer.from(JSON.stringify(complaintNotification)),
          undefined,
        );
      } finally {
        Logger.overrideLogger(new Logger());
      }
      expect(bounceRes.httpStatus).toBe(200);
      expect(complaintRes.httpStatus).toBe(200);
      expect(upserted).toHaveLength(3);
      expect(upserted[0]).toMatchObject({
        email: "ses-bounce@example.edu",
        reason: "HARD_BOUNCE",
        provider: "ses",
      });
      expect(upserted[1]).toMatchObject({
        email: "ses-complaint@example.edu",
        reason: "COMPLAINT",
        provider: "ses",
      });
      expect(sesStdoutLines).toHaveLength(3);
      expect(sesStdoutLines.join("\n")).not.toContain("ses-bounce@example.edu");
      expect(sesStdoutLines.join("\n")).not.toContain("ses-complaint@example.edu");
      expect(sesStdoutLines.join("\n")).not.toContain("Alice Smith");
      expect(JSON.parse(sesStdoutLines[0]!)).toMatchObject({
        severity: "WARNING",
        service: "credify-backend",
        errorCode: "EMAIL_SUPPRESSED",
        meta: {
          event: "email.suppressed",
          errorCode: "EMAIL_SUPPRESSED",
          provider: "ses",
          reason: "HARD_BOUNCE",
          domainPreview: "example.edu",
        },
      });
      expect(JSON.parse(sesStdoutLines[1]!)).toMatchObject({
        severity: "WARNING",
        service: "credify-backend",
        errorCode: "EMAIL_SUPPRESSED",
        meta: {
          event: "email.suppressed",
          errorCode: "EMAIL_SUPPRESSED",
          provider: "ses",
          reason: "COMPLAINT",
          domainPreview: "example.edu",
        },
      });
      expect(JSON.parse(sesStdoutLines[2]!)).toMatchObject({
        severity: "WARNING",
        service: "credify-backend",
        errorCode: "EMAIL_SUPPRESSED",
        meta: {
          event: "email.suppressed",
          errorCode: "EMAIL_SUPPRESSED",
          provider: "ses",
          reason: "COMPLAINT",
          domainPreview: "unknown",
        },
      });

      // Expired X.509 cert rejected with 401
      const expiredEnv = signEnvelope(
        {
          Type: "Notification",
          MessageId: "m-exp-1",
          TopicArn: topicArn,
          Message: JSON.stringify({
            notificationType: "Complaint",
            complaint: { complainedRecipients: [{ emailAddress: "exp@example.edu" }] },
          }),
          Timestamp: new Date().toISOString(),
          SigningCertURL: certUrlExpired,
        },
        expiredCert.privateKey,
        "2",
      );
      const expiredRes = await service.handleSesSnsWebhook(
        Buffer.from(JSON.stringify(expiredEnv)),
        undefined,
      );
      expect(expiredRes.httpStatus).toBe(401);
      expect(upserted).toHaveLength(3);
    });
  });

  describe("EmailService Universal Suppression (AC-5)", () => {
    it("filters partial multi-recipient lists, skips transport on full suppression, logs EMAIL_SUPPRESSED, and increments metric across send() and sendForOrganization()", async () => {
      const suppressedHash = hashSuppressedEmail("bounced@example.edu");
      const suppressionRepo = {
        findActiveByEmailHashes: vi.fn(async (hashes: string[]) =>
          hashes.includes(suppressedHash)
            ? [
                {
                  id: "sup_1",
                  emailHash: suppressedHash,
                  domainPreview: "example.edu",
                  reason: "HARD_BOUNCE",
                  provider: "resend",
                  sourceEventId: "ev_1",
                  diagnosticCode: "550",
                  createdAt: new Date(),
                  expiresAt: null,
                },
              ]
            : [],
        ),
      };
      const sendSpy = vi.fn(async () => ({
        provider: "console" as const,
        messageId: "msg_ok_1",
        accepted: true,
      }));
      const providerManager = {
        getActiveProvider: () => ({ id: "console" as const, send: sendSpy }),
      } as unknown as EmailProviderManager;
      const metrics = new MetricsService();
      const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

      const emailService = new EmailService(
        providerManager,
        undefined,
        undefined,
        undefined,
        undefined,
        metrics,
        undefined,
        suppressionRepo as never,
      );

      // Partial multi-recipient suppression: sends ONLY to allowed@example.edu
      const partialRes = await emailService.send({
        to: ["bounced@example.edu", "allowed@example.edu"],
        subject: "Credential issued",
        text: "Hello",
        html: "<p>Hello</p>",
      });
      expect(partialRes.accepted).toBe(true);
      expect(partialRes.messageId).toBe("msg_ok_1");
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith(
        expect.objectContaining({ to: ["allowed@example.edu"] }),
      );

      // Full suppression via sendForOrganization: does NOT invoke transport
      const fullRes = await emailService.sendForOrganization("org_1", {
        to: "bounced@example.edu",
        subject: "Credential issued",
        text: "Hello",
        html: "<p>Hello</p>",
      });
      expect(fullRes).toMatchObject({
        accepted: false,
        suppressed: true,
        suppressionReason: "HARD_BOUNCE",
        messageId: null,
      });
      expect(sendSpy).toHaveBeenCalledTimes(1);

      // Structured WARN log includes object metadata with errorCode: "EMAIL_SUPPRESSED"
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Suppressed outbound email recipient"),
        expect.objectContaining({
          errorCode: "EMAIL_SUPPRESSED",
          reason: "HARD_BOUNCE",
          provider: "console",
        }),
      );

      // Metric incremented for each suppressed recipient
      const metricsText = await metrics.getMetricsText();
      expect(metricsText).toContain(
        'credify_email_suppressed_total{reason="HARD_BOUNCE",provider="console"} 2',
      );
    });
  });

  describe("EmailVelocityRampService (AC-6)", () => {
    it("enforces Day-1 ramp without polluting set on 429 burst and lifts automatically on domain verification or paid upgrade", async () => {
      process.env.BILLING_ENABLED = "true";
      process.env.NEW_ORG_EMAIL_RAMP_DAY1 = "2";
      process.env.NEW_ORG_EMAIL_RAMP_DAY7 = "5";
      delete process.env.REDIS_URL;

      const state = {
        id: "org_new_1",
        createdAt: new Date(Date.now() - 60_000), // < 24h old
        verifiedDomain: null as string | null,
        planKey: "free",
        smtpConfig: null as { activeMode: string; verificationStatus: string } | null,
      };
      const orgRepo = {
        findEmailRampStateById: vi.fn(async () => ({ ...state })),
      };
      const metrics = new MetricsService();
      const billingPort = {
        isBillingEnabled: () => true,
        getDefaultPlanKey: () => "free",
        getEffectiveEntitlements: async () => ({
          hideCredifyBranding: false,
          customEmail: false,
          sso: false,
          walletPasses: true,
          lms: true,
          mcp: true,
        }),
      };
      const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

      const service = new EmailVelocityRampService(orgRepo as never, billingPort, metrics);

      // First recipient passes (1/2)
      await expect(
        service.assertWithinVelocityRamp("org_new_1", ["a@example.edu"]),
      ).resolves.toBeUndefined();

      // Burst of 2 new recipients would push projected to 3 > 2 -> rejected WITHOUT polluting set!
      await expect(
        service.assertWithinVelocityRamp("org_new_1", ["b@example.edu", "c@example.edu"]),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: "EMAIL_VELOCITY_RAMP_EXCEEDED",
          metric: "emailVelocityRamp",
        }),
      });

      // Because burst did NOT pollute the set, 1 more recipient still fits (2/2)!
      await expect(
        service.assertWithinVelocityRamp("org_new_1", ["b@example.edu"]),
      ).resolves.toBeUndefined();

      // 3rd unique recipient hits sync 429 SafetyLimitExceededException & async EmailVelocityRampExceededError
      await expect(
        service.assertWithinVelocityRamp("org_new_1", ["d@example.edu"], { mode: "sync" }),
      ).rejects.toThrow(SafetyLimitExceededException);
      await expect(
        service.assertWithinVelocityRamp("org_new_1", ["d@example.edu"], { mode: "async" }),
      ).rejects.toThrow(EmailVelocityRampExceededError);

      // Structured WARN log + metric emitted
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("velocity ramp"),
        expect.objectContaining({
          errorCode: "EMAIL_VELOCITY_RAMP_EXCEEDED",
          metric: "emailVelocityRamp",
          httpStatus: 429,
          organizationId: "org_new_1",
        }),
      );
      const metricsText = await metrics.getMetricsText();
      expect(metricsText).toContain(
        'credify_quota_rejections_total{code="EMAIL_VELOCITY_RAMP_EXCEEDED",metric="emailVelocityRamp"} 3',
      );

      // Domain verification lifts ramp immediately
      state.verifiedDomain = "acme.edu";
      await expect(
        service.assertWithinVelocityRamp("org_new_1", ["e@example.edu", "f@example.edu"]),
      ).resolves.toBeUndefined();

      // Paid upgrade also lifts ramp even without domain verification
      state.verifiedDomain = null;
      state.planKey = "pro";
      await expect(
        service.assertWithinVelocityRamp("org_new_1", ["g@example.edu", "h@example.edu"]),
      ).resolves.toBeUndefined();

      await service.onModuleDestroy();
    });
  });

  describe("Mode B regression coverage (SNS 502, domain recompute, quota-before-ramp, async self-preview)", () => {
    it("returns deterministic 502 SNS_CONFIRMATION_FAILED without throwing when SNS SubscriptionConfirmation fetch fails", async () => {
      const topicArn = "arn:aws:sns:us-east-1:123456789012:credify-ses-events";
      process.env.SES_SNS_TOPIC_ARN = topicArn;

      const validCert = createSelfSignedRsaCert(
        new Date(Date.now() - 3600_000),
        new Date(Date.now() + 86_400_000),
      );
      const certUrl = "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-fail.pem";
      const subscribeUrl =
        "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=test&Token=tokfail";

      const ssrfHttp = {
        requestText: vi.fn(async (url: string) => {
          if (url === certUrl) {
            return { status: 200, body: validCert.certPem, headers: {} };
          }
          throw new Error("ECONNRESET");
        }),
      };
      const service = new MailWebhooksService({ upsert: vi.fn() } as never, ssrfHttp as never);

      const envBase: Record<string, unknown> = {
        Type: "SubscriptionConfirmation",
        MessageId: "m-sub-netfail",
        Token: "tokfail",
        TopicArn: topicArn,
        Message: "You have chosen to subscribe to the topic.",
        SubscribeURL: subscribeUrl,
        Timestamp: new Date().toISOString(),
        SigningCertURL: certUrl,
      };
      const canonical = buildSnsCanonicalStringToSign(envBase)!;
      const signer = createSign("RSA-SHA256");
      signer.update(canonical, "utf8");
      const signed = {
        ...envBase,
        SignatureVersion: "2",
        Signature: signer.sign(validCert.privateKey, "base64"),
      };

      const res = await service.handleSesSnsWebhook(Buffer.from(JSON.stringify(signed)), undefined);
      expect(res.httpStatus).toBe(502);
      expect(res.body).toMatchObject({ code: "SNS_CONFIRMATION_FAILED" });
    });

    it("auto-populates custom_domain/ses_dkim, recomputes on removal/mode-switch, and preserves dns_txt", async () => {
      let orgState: {
        id: string;
        verifiedDomain: string | null;
        verifiedDomainSource: string | null;
        domainVerifiedAt: Date | null;
      } = {
        id: "org_dom_1",
        verifiedDomain: null,
        verifiedDomainSource: null,
        domainVerifiedAt: null,
      };
      let activeCustomDomains: Array<{
        hostname: string;
        isPrimary: boolean;
        verifiedAt: Date | null;
      }> = [{ hostname: "certs.acme.edu", isPrimary: true, verifiedAt: new Date("2026-12-01") }];
      let smtpConfig: {
        activeMode: string;
        verificationStatus: string;
        sesDomain: string | null;
        verifiedAt: Date | null;
      } | null = {
        activeMode: "SES_DKIM",
        verificationStatus: "VERIFIED",
        sesDomain: "mail.acme.edu",
        verifiedAt: new Date("2026-12-02"),
      };

      const prismaMock = {
        organization: {
          updateMany: vi.fn(
            async ({
              where,
              data,
            }: {
              where: Record<string, unknown>;
              data: Record<string, unknown>;
            }) => {
              if (where.verifiedDomain === null && orgState.verifiedDomain !== null) {
                return { count: 0 };
              }
              orgState = {
                ...orgState,
                verifiedDomain: (data.verifiedDomain as string | null) ?? null,
                verifiedDomainSource: (data.verifiedDomainSource as string | null) ?? null,
                domainVerifiedAt: (data.domainVerifiedAt as Date | null) ?? null,
              };
              return { count: 1 };
            },
          ),
          findFirst: vi.fn(async () => ({ ...orgState })),
          update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
            orgState = {
              ...orgState,
              verifiedDomain: (data.verifiedDomain as string | null) ?? null,
              verifiedDomainSource: (data.verifiedDomainSource as string | null) ?? null,
              domainVerifiedAt: (data.domainVerifiedAt as Date | null) ?? null,
            };
            return orgState;
          }),
        },
        customDomain: {
          findMany: vi.fn(async () => [...activeCustomDomains]),
        },
        smtpConfig: {
          findUnique: vi.fn(async () => (smtpConfig ? { ...smtpConfig } : null)),
          findFirst: vi.fn(async () => (smtpConfig ? { ...smtpConfig } : null)),
        },
      };

      const orgRepo = new OrganizationRepository(prismaMock as never);

      // 1. Auto-populate custom_domain when unset
      const setCustom = await orgRepo.setVerifiedDomainIfUnset(
        "org_dom_1",
        "certs.acme.edu",
        "custom_domain",
      );
      expect(setCustom).toBe(true);
      expect(orgState.verifiedDomain).toBe("certs.acme.edu");
      expect(orgState.verifiedDomainSource).toBe("custom_domain");

      // 2. Deleting custom domain falls back cleanly to verified SES DKIM domain
      activeCustomDomains = [];
      await orgRepo.recomputeVerifiedDomain("org_dom_1");
      expect(orgState.verifiedDomain).toBe("mail.acme.edu");
      expect(orgState.verifiedDomainSource).toBe("ses_dkim");

      // 3. Switching SES DKIM to PENDING clears stale ses_dkim badge
      smtpConfig = { ...smtpConfig!, verificationStatus: "PENDING" };
      await orgRepo.recomputeVerifiedDomain("org_dom_1");
      expect(orgState.verifiedDomain).toBeNull();
      expect(orgState.verifiedDomainSource).toBeNull();

      // 4. Standalone dns_txt verification is strictly preserved on recompute
      orgState = {
        id: "org_dom_1",
        verifiedDomain: "acme.edu",
        verifiedDomainSource: "dns_txt",
        domainVerifiedAt: new Date("2026-12-03"),
      };
      await orgRepo.recomputeVerifiedDomain("org_dom_1");
      expect(orgState.verifiedDomain).toBe("acme.edu");
      expect(orgState.verifiedDomainSource).toBe("dns_txt");

      // 5. OrgEmailService calls recomputeVerifiedDomain on upsertSmtpConfig & initSesDkim
      const recomputeSpy = vi.fn(async () => undefined);
      const emailConfigRepo = {
        findInternalByOrganizationId: vi.fn(async () => null),
        upsertSmtpConfig: vi.fn(async (input: Record<string, unknown>) => ({
          id: input.id,
          organizationId: input.organizationId,
          activeMode: "PLATFORM_DEFAULT",
          configuredMode: "CUSTOM_SMTP",
          verificationStatus: "PENDING",
          fromName: input.fromName,
          fromAddress: input.fromAddress,
          replyTo: null,
          smtpHost: input.smtpHost,
          smtpPort: input.smtpPort,
          smtpSecure: input.smtpSecure,
          smtpUsername: null,
          hasSmtpPassword: false,
          sesDomain: null,
          sesRegion: null,
          sesDkimRecordsJson: null,
          verifiedAt: null,
          lastTestedAt: null,
          lastError: null,
          updatedAt: new Date(),
        })),
        listActiveOrgSesDomainsExcludingOrg: vi.fn(async () => []),
        upsertSesInitConfig: vi.fn(async (input: Record<string, unknown>) => ({
          id: input.id,
          organizationId: input.organizationId,
          activeMode: "PLATFORM_DEFAULT",
          configuredMode: "SES_DKIM",
          verificationStatus: "PENDING",
          fromName: input.fromName,
          fromAddress: input.fromAddress,
          replyTo: null,
          smtpHost: null,
          smtpPort: null,
          smtpSecure: false,
          smtpUsername: null,
          hasSmtpPassword: false,
          sesDomain: input.sesDomain,
          sesRegion: input.sesRegion,
          sesDkimRecordsJson: input.sesDkimRecords,
          verifiedAt: null,
          lastTestedAt: null,
          lastError: null,
          updatedAt: new Date(),
        })),
      };
      const orgEmailService = new OrgEmailService(
        emailConfigRepo as never,
        { encrypt: vi.fn(), decrypt: vi.fn() } as never,
        { resolveAndPinSmtpHost: vi.fn(async () => undefined) } as never,
        {
          isAvailable: () => true,
          createDomainIdentity: vi.fn(async () => ({
            region: "us-east-1",
            dkimTokens: ["t1"],
            dnsRecords: [],
          })),
        } as never,
        undefined,
        undefined,
        { recomputeVerifiedDomain: recomputeSpy } as never,
      );

      await orgEmailService.upsertSmtpConfig("org_dom_1", {
        fromName: "Acme",
        fromAddress: "certs@acme.edu",
        smtpHost: "smtp.acme.edu",
        smtpPort: 587,
        smtpSecure: false,
      });
      await orgEmailService.initSesDkim("org_dom_1", {
        sesDomain: "new-mail.acme.edu",
        fromName: "Acme",
        fromAddress: "certs@new-mail.acme.edu",
      });
      expect(recomputeSpy).toHaveBeenCalledTimes(2);
      expect(recomputeSpy).toHaveBeenNthCalledWith(1, "org_dom_1");
      expect(recomputeSpy).toHaveBeenNthCalledWith(2, "org_dom_1");
    });

    it("enforces credentials 402 quota before velocity ramp on single issuance with externalId and exempts active org-member emails in async sendCredentialEmail", async () => {
      const assertPlanLimit = vi.fn(async () => {
        throw new PlanLimitExceededException({
          metric: "credentials",
          currentUsage: 50,
          requestedDelta: 1,
          effectiveLimit: 50,
          planKey: "free",
        });
      });
      const assertWithinVelocityRamp = vi.fn(async () => undefined);
      const hasActiveMemberEmail = vi.fn(
        async (_orgId: string, email: string) => email.toLowerCase() === "founder@acme.edu",
      );

      const service = new B2bCredentialsService(
        {} as never,
        {
          findSuspensionStateById: vi.fn(async () => ({
            id: "org_q_1",
            suspendedAt: null,
            quarantinePublicPortal: false,
          })),
          findPortalProfileById: vi.fn(async () => ({
            id: "org_q_1",
            name: "Acme",
            slug: "acme",
            logoUrl: null,
            brandPrimaryColor: null,
            faviconUrl: null,
            hideCredifyBranding: false,
            issuerWebsiteUrl: null,
            portalSupportEmail: null,
            portalFooterText: null,
            linkedinOrganizationId: null,
            logoStorageKey: null,
          })),
        } as never,
        {} as never,
        {} as never,
        {
          findExistingExternalIdsInWorkspace: vi.fn(async () => []),
          findInternalForClaimEmail: vi.fn(async (_o: string, _w: string, credId: string) => ({
            id: credId,
            publicCode: "pub_code_1",
            isTest: false,
            sendRecipientEmail: true,
            recipientEmail:
              credId === "crd_self" ? "founder@acme.edu" : "external-learner@example.org",
            recipientName: "Learner",
            achievementId: null,
            achievementName: "Course",
            achievementDescription: "Desc",
            issuedAt: new Date(),
            claimTokenHash: null,
          })),
        } as never,
        {} as never,
        {} as never,
        { assertPlanLimit } as never,
        { getConfiguredBaseOrigin: () => "https://credify.test" } as never,
        {} as never,
        {} as never,
        {
          sendForOrganization: vi.fn(async () => ({
            accepted: true,
            provider: "console",
            messageId: "msg-1",
          })),
        } as never,
        {} as never,
        {
          resolvePortalBaseUrl: vi.fn(async () => "https://credify.test"),
          buildCredentialPortalUrl: vi.fn(() => "https://credify.test/c/pub_code_1"),
        } as never,
        undefined,
        undefined,
        undefined,
        undefined,
        { assertCanSendLiveSingleCredentialEmail: vi.fn(async () => undefined) } as never,
        { assertWithinVelocityRamp } as never,
        { hasActiveMemberEmail } as never,
      );

      // 1. Over-quota single issuance with externalId throws 402 BEFORE touching velocity ramp
      await expect(
        service.issueCredentialV1WithMeta("org_q_1", "ws_q_1", {
          recipientName: "Learner",
          recipientEmail: "external-learner@example.org",
          achievementName: "Course",
          achievementDescription: "Desc",
          externalId: "ext-over-quota-1",
          sendRecipientEmail: true,
        }),
      ).rejects.toBeInstanceOf(PlanLimitExceededException);
      expect(assertPlanLimit).toHaveBeenCalledWith("org_q_1", "credentials", 1);
      expect(assertWithinVelocityRamp).not.toHaveBeenCalled();

      // 2. Async sendCredentialEmail passes excludeEmail for active org member, null for external recipient
      const prevJwtSecret = process.env.JWT_SECRET;
      process.env.JWT_SECRET = "unit-test-only-placeholder-0123456789";
      try {
        await service.sendCredentialEmail({
          organizationId: "org_q_1",
          workspaceId: "ws_q_1",
          credentialId: "crd_self",
        });
        expect(assertWithinVelocityRamp).toHaveBeenLastCalledWith("org_q_1", ["founder@acme.edu"], {
          mode: "async",
          excludeEmail: "founder@acme.edu",
        });

        await service.sendCredentialEmail({
          organizationId: "org_q_1",
          workspaceId: "ws_q_1",
          credentialId: "crd_ext",
        });
        expect(assertWithinVelocityRamp).toHaveBeenLastCalledWith(
          "org_q_1",
          ["external-learner@example.org"],
          { mode: "async", excludeEmail: null },
        );
      } finally {
        if (prevJwtSecret === undefined) {
          delete process.env.JWT_SECRET;
        } else {
          process.env.JWT_SECRET = prevJwtSecret;
        }
      }
    });
  });
});
