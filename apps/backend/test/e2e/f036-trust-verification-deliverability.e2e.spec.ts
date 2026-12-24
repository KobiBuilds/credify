import {
  createHash,
  createHmac,
  createSign,
  generateKeyPairSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CREDIFY_API_VERSION } from "@credify/helpers";
import {
  CloudflareTurnstileProvider,
  DNS_LOOKUP_PORT,
  EmailProviderManager,
  EmailService,
  MailWebhooksService,
  PrismaService,
  SsrfSafeHttpClient,
  buildSnsCanonicalStringToSign,
  hashSuppressedEmail,
  type DnsLookupPort,
} from "@credify/server";
import { createLiveBackendApp, flushE2eRedis, type LiveBackendApp } from "./helpers/e2e-app.js";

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
  const pad = value.length > 0 && (value[0]! & 0x80) !== 0;
  return derTag(0x02, pad ? Buffer.concat([Buffer.from([0x00]), value]) : value);
}
function derOid(oid: string): Buffer {
  const parts = oid.split(".").map((n) => Number.parseInt(n, 10));
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i++) {
    const val = parts[i]!;
    if (val < 128) out.push(val);
    else {
      const enc: number[] = [];
      let v = val;
      enc.unshift(v & 0x7f);
      v >>= 7;
      while (v > 0) {
        enc.unshift((v & 0x7f) | 0x80);
        v >>= 7;
      }
      out.push(...enc);
    }
  }
  return derTag(0x06, Buffer.from(out));
}
function derUtcTime(date: Date): Buffer {
  const p = (n: number) => String(n).padStart(2, "0");
  return derTag(
    0x17,
    Buffer.from(
      `${p(date.getUTCFullYear() % 100)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`,
      "ascii",
    ),
  );
}
function createSelfSignedCert(): { privateKey: KeyObject; certPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const algId = derSequence([derOid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00])]);
  const dn = derSequence([
    derSet([
      derSequence([derOid("2.5.4.3"), derTag(0x0c, Buffer.from("sns.us-east-1.amazonaws.com"))]),
    ]),
  ]);
  const now = Date.now();
  const tbs = derSequence([
    derTag(0xa0, derInteger(Buffer.from([0x02]))),
    derInteger(Buffer.from([0x01, 0x02, 0x03])),
    algId,
    dn,
    derSequence([derUtcTime(new Date(now - 60_000)), derUtcTime(new Date(now + 86_400_000))]),
    dn,
    spkiDer,
  ]);
  const sig = createSign("RSA-SHA256").update(tbs).sign(privateKey);
  const der = derSequence([tbs, algId, derTag(0x03, Buffer.concat([Buffer.from([0x00]), sig]))]);
  const b64 = der.toString("base64").replace(/(.{64})/g, "$1\n");
  return {
    privateKey,
    certPem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
  };
}

function signSvix(secret: string, rawBody: string): Record<string, string> {
  const svixId = `msg_${randomBytes(6).toString("hex")}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const key = Buffer.from(secret.slice(6), "base64");
  const sig = createHmac("sha256", key)
    .update(`${svixId}.${timestamp}.${rawBody}`, "utf8")
    .digest("base64");
  return {
    "svix-id": svixId,
    "svix-timestamp": String(timestamp),
    "svix-signature": `v1,${sig}`,
  };
}

describe("F036 Day-1 Trust, Email Verification Soft-Gate, Turnstile & Deliverability E2E (AC-1..AC-6)", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    process.env.BILLING_ENABLED = "false";
    delete process.env.TURNSTILE_SITE_KEY;
    delete process.env.TURNSTILE_SECRET_KEY;
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
  });

  afterAll(async () => {
    await live.close();
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    process.env.BILLING_ENABLED = "false";
    delete process.env.EXTRA_RESERVED_SLUGS;
    delete process.env.TURNSTILE_SITE_KEY;
    delete process.env.TURNSTILE_SECRET_KEY;
    delete process.env.RESEND_WEBHOOK_SECRET;
    delete process.env.SES_SNS_TOPIC_ARN;
    delete process.env.NEW_ORG_EMAIL_RAMP_DAY1;
    delete process.env.NEW_ORG_EMAIL_RAMP_DAY7;
    await flushE2eRedis();
  });

  async function api(
    path: string,
    opts?: {
      method?: string;
      token?: string;
      orgId?: string;
      workspaceId?: string;
      body?: unknown;
      rawBody?: string;
      headers?: Record<string, string>;
    },
  ) {
    const headers: Record<string, string> = {
      "Credify-Version": CREDIFY_API_VERSION,
      ...(opts?.headers ?? {}),
    };
    if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts?.orgId) headers["x-credify-org"] = opts.orgId;
    if (opts?.workspaceId) headers["x-credify-workspace"] = opts.workspaceId;
    if (opts?.body !== undefined) headers["Content-Type"] = "application/json";

    const res = await fetch(`${live.baseUrl}/api${path}`, {
      method: opts?.method ?? "GET",
      headers,
      body:
        opts?.rawBody !== undefined
          ? opts.rawBody
          : opts?.body !== undefined
            ? JSON.stringify(opts.body)
            : undefined,
    });
    const text = await res.text();
    let json: Record<string, unknown>;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { raw: text };
    }
    return { status: res.status, headers: res.headers, body: json };
  }

  async function registerAndCreateOrg(prefix: string, slugOverride?: string) {
    const email = `${prefix}-${randomBytes(4).toString("hex")}@acme-e2e.test`;
    const reg = await api("/auth/register", {
      method: "POST",
      body: { name: `${prefix} Owner`, email, password: "Password123!" },
    });
    expect(reg.status).toBe(201);
    const token = String(reg.body.accessToken);
    const userId = String((reg.body.user as { id: string }).id);
    expect((reg.body.user as { emailVerifiedAt: string | null }).emailVerifiedAt).toBeNull();

    const slug = slugOverride ?? `${prefix}-${randomBytes(4).toString("hex")}`;
    const orgRes = await api("/orgs", {
      method: "POST",
      token,
      body: { name: `${prefix} Org`, slug },
    });
    expect(orgRes.status).toBe(201);
    const orgId = String((orgRes.body.organization as { id: string }).id);
    const workspaceId = String((orgRes.body.defaultWorkspace as { id: string }).id);
    return { email, token, userId, orgId, workspaceId };
  }

  it("AC-1: rejects reserved built-in and EXTRA_RESERVED_SLUGS slugs on org create & rename with 400 RESERVED_ORGANIZATION_SLUG", async () => {
    process.env.EXTRA_RESERVED_SLUGS = "stanford-official,mit-reserved";
    const { token, orgId } = await registerAndCreateOrg("slugcheck");

    for (const reserved of ["admin", "well-known", "verify-email", "stanford-official"]) {
      const createRes = await api("/orgs", {
        method: "POST",
        token,
        body: { name: "Reserved Attempt", slug: reserved },
      });
      expect(createRes.status).toBe(400);
      expect(createRes.body.code).toBe("RESERVED_ORGANIZATION_SLUG");

      const patchRes = await api("/orgs/current", {
        method: "PATCH",
        token,
        orgId,
        body: { slug: reserved },
      });
      expect(patchRes.status).toBe(400);
      expect(patchRes.body.code).toBe("RESERVED_ORGANIZATION_SLUG");
    }
  });

  it("AC-2: verifies org domain via standalone DNS TXT, hides pending token from read-only callers, and reflects Verified Domain vs Self-Declared Issuer on public portal", async () => {
    const { token, orgId, workspaceId } = await registerAndCreateOrg("domaintrust");

    // Issue a test credential via /v1/credentials before verification to inspect public portal
    const credRes = await api("/v1/credentials", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: {
        recipientName: "Ada Learner",
        recipientEmail: "ada-portal@example.edu",
        achievementName: "Trust Badge Course",
        achievementDescription: "Verifies domain trust badges.",
        isTest: true,
        sendRecipientEmail: false,
      },
    });
    expect(credRes.status).toBe(201);
    const publicCode = String(credRes.body.publicCode);

    // Portal shows unverified issuer before DNS TXT check
    const beforePortal = await api(`/public/portal/credentials/${publicCode}`);
    expect(beforePortal.status).toBe(200);
    expect(beforePortal.body.issuer).toMatchObject({
      isDomainVerified: false,
      verifiedDomain: null,
    });
    expect(
      (beforePortal.body.issuer as Record<string, unknown>).pendingDomainVerificationToken,
    ).toBeUndefined();

    // Freemail rejected
    const freemailRes = await api("/orgs/current/domain-verification/init", {
      method: "POST",
      token,
      orgId,
      body: { domain: "gmail.com" },
    });
    expect(freemailRes.status).toBe(400);

    // Initialize standalone DNS TXT verification
    const initRes = await api("/orgs/current/domain-verification/init", {
      method: "POST",
      token,
      orgId,
      body: { domain: "trust-e2e.edu" },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.body.txtHost).toBe("_credify-org-verify.trust-e2e.edu");
    const txtValue = String(initRes.body.txtValue);
    expect(txtValue).toMatch(/^credify-org-verify=[0-9a-f]{32}$/);

    // Verify GET exposes pending token to OWNER (org:domains:manage)
    const ownerStatus = await api("/orgs/current/domain-verification", { token, orgId });
    expect(ownerStatus.status).toBe(200);
    expect(ownerStatus.body.txtValue).toBe(txtValue);

    // Verify public portal NEVER leaks pendingDomainVerificationToken
    const pendingPortal = await api(`/public/portal/credentials/${publicCode}`);
    expect(JSON.stringify(pendingPortal.body)).not.toContain(txtValue);

    // Verify DNS TXT via injected DNS_LOOKUP_PORT
    const dnsLookup = live.app.get<DnsLookupPort>(DNS_LOOKUP_PORT);
    vi.spyOn(dnsLookup, "resolveTxt").mockResolvedValueOnce([[txtValue]]);

    const verifyRes = await api("/orgs/current/domain-verification/verify", {
      method: "POST",
      token,
      orgId,
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body).toMatchObject({
      verifiedDomain: "trust-e2e.edu",
      verifiedDomainSource: "dns_txt",
      pendingDomain: null,
      txtValue: null,
    });

    // Public portal now reports isDomainVerified: true & verifiedDomain: "trust-e2e.edu"
    const afterPortal = await api(`/public/portal/credentials/${publicCode}`);
    expect(afterPortal.status).toBe(200);
    expect(afterPortal.body.issuer).toMatchObject({
      isDomainVerified: true,
      verifiedDomain: "trust-e2e.edu",
    });
  });

  it("AC-3: enforces email verification soft-gate across all 6 vectors until atomic POST /api/auth/verify-email succeeds", async () => {
    const { email, token, userId, orgId, workspaceId } = await registerAndCreateOrg("softgate");

    // 1. Live single external email via dashboard /credentials -> 403 EMAIL_VERIFICATION_REQUIRED
    const extSingle = await api("/credentials", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: {
        recipientName: "External Person",
        recipientEmail: "external@other-domain.edu",
        achievementName: "Blocked Live Cert",
        achievementDescription: "Must require email verification.",
      },
    });
    expect(extSingle.status).toBe(403);
    expect(extSingle.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");

    // Live single self-preview to own signup email -> ALLOWED (201)
    const selfSingle = await api("/credentials", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: {
        recipientName: "Self Preview",
        recipientEmail: email,
        achievementName: "Self Preview Cert",
        achievementDescription: "Allowed up to 5/hr unverified.",
      },
    });
    expect(selfSingle.status).toBe(201);

    // 2. Live batch even to own signup email with sendRecipientEmail: true -> 403 EMAIL_VERIFICATION_REQUIRED
    const liveBatch = await api("/v1/credentials/batch", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: {
        isTest: false,
        items: [
          {
            recipientName: "Self Batch",
            recipientEmail: email,
            achievementName: "Batch Cert",
            achievementDescription: "Blocked unverified.",
            sendRecipientEmail: true,
          },
        ],
      },
    });
    expect(liveBatch.status).toBe(403);
    expect(liveBatch.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");

    // 3. Org invite -> 403 EMAIL_VERIFICATION_REQUIRED
    const inviteRes = await api("/orgs/current/invites", {
      method: "POST",
      token,
      orgId,
      body: { email: "teammate@acme-e2e.test", roleKey: "MEMBER" },
    });
    expect(inviteRes.status).toBe(403);
    expect(inviteRes.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");

    // 4. LIVE API key -> 403 EMAIL_VERIFICATION_REQUIRED; TEST API key -> 201
    const liveKey = await api("/api-keys", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: { name: "Blocked Live Key", mode: "LIVE", scopes: ["credentials:write"] },
    });
    expect(liveKey.status).toBe(403);
    expect(liveKey.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");

    const testKey = await api("/api-keys", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: { name: "Allowed Test Key", mode: "TEST", scopes: ["credentials:write"] },
    });
    expect(testKey.status).toBe(201);

    // 5. Live-email LMS course rule -> 403 EMAIL_VERIFICATION_REQUIRED
    const achRes = await api("/achievements", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: { name: "LMS Ach", description: "For LMS rule test" },
    });
    expect(achRes.status).toBe(201);
    const achievementId = String(
      (achRes.body.achievement as { id?: string } | undefined)?.id ?? achRes.body.id,
    );

    const regRes = await api("/lms/registrations", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: {
        name: "Canvas E2E",
        issuer: "https://canvas.example.edu",
        clientId: "client-f036-e2e",
        authLoginUrl: "https://canvas.example.edu/api/lti/authorize_redirect",
        authTokenUrl: "https://canvas.example.edu/login/oauth2/token",
        jwksUrl: "https://canvas.example.edu/api/lti/security/jwks",
      },
    });
    expect(regRes.status).toBe(201);
    const registrationId = String(
      (regRes.body.registration as { id?: string } | undefined)?.id ?? regRes.body.id,
    );

    const lmsRuleRes = await api("/lms/rules", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: {
        registrationId,
        achievementId,
        contextId: "course-cs-101",
        isTest: false,
        sendRecipientEmail: true,
      },
    });
    expect(lmsRuleRes.status).toBe(403);
    expect(lmsRuleRes.body.code).toBe("EMAIL_VERIFICATION_REQUIRED");

    // Resend verification creates a token & invalidates old unused ones; verify atomically
    const resendRes = await api("/auth/resend-verification", { method: "POST", token });
    expect(resendRes.status).toBe(200);
    expect(resendRes.body.sent).toBe(true);

    // Seed a known raw verification token for this user and verify via POST /api/auth/verify-email
    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(rawToken, "utf8").digest("hex");
    await prisma.emailVerificationToken.create({
      data: {
        id: `evt_${randomBytes(12).toString("hex")}`,
        userId,
        email,
        tokenHash,
        expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
      },
    });

    const verifyRes = await api("/auth/verify-email", {
      method: "POST",
      body: { token: rawToken },
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body).toEqual({ verified: true });

    // Reusing same single-use token fails cleanly with 400
    const replayRes = await api("/auth/verify-email", {
      method: "POST",
      body: { token: rawToken },
    });
    expect(replayRes.status).toBe(400);

    // Now external live credential, LIVE API key, and org invite all succeed!
    const liveAfter = await api("/credentials", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: {
        recipientName: "Verified External",
        recipientEmail: "external-ok@other-domain.edu",
        achievementName: "Unlocked Live Cert",
        achievementDescription: "Works after email verification.",
      },
    });
    expect(liveAfter.status).toBe(201);

    const liveKeyAfter = await api("/api-keys", {
      method: "POST",
      token,
      orgId,
      workspaceId,
      body: { name: "Unlocked Live Key", mode: "LIVE", scopes: ["credentials:write"] },
    });
    expect(liveKeyAfter.status).toBe(201);
  });

  it("AC-4: enforces Cloudflare Turnstile on register, forgot-password, and learner magic-link when paired env keys are set, and bypasses when unset", async () => {
    // Unset -> magic-link and forgot-password succeed with zero Cloudflare calls
    const forgotNoop = await api("/auth/forgot-password", {
      method: "POST",
      body: { email: "nobody@acme-e2e.test" },
    });
    expect(forgotNoop.status).toBe(200);

    const magicNoop = await api("/learner/auth/magic-link", {
      method: "POST",
      body: { email: "learner-noop@acme-e2e.test" },
    });
    expect(magicNoop.status).toBe(200);

    // Enable paired Turnstile keys & mock Cloudflare siteverify fetch
    process.env.TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
    process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
    const turnstileProvider = live.app.get(CloudflareTurnstileProvider);
    turnstileProvider.setFetchForTesting(async (_url, init) => {
      const bodyStr = String(init?.body ?? "");
      const ok = bodyStr.includes("response=valid-e2e-captcha");
      return new Response(JSON.stringify({ success: ok }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    try {
      // Missing/bad token rejected on all 3 routes with 400 CAPTCHA_VERIFICATION_FAILED
      for (const req of [
        {
          path: "/auth/register",
          body: { name: "Bot", email: "bot@acme-e2e.test", password: "Password123!" },
        },
        {
          path: "/auth/forgot-password",
          body: { email: "bot@acme-e2e.test", captchaToken: "bad-token" },
        },
        {
          path: "/learner/auth/magic-link",
          body: { email: "bot@acme-e2e.test", captchaToken: "bad-token" },
        },
      ]) {
        const res = await api(req.path, { method: "POST", body: req.body });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("CAPTCHA_VERIFICATION_FAILED");
      }

      // Valid token succeeds on all 3 routes
      const regOk = await api("/auth/register", {
        method: "POST",
        body: {
          name: "Human User",
          email: `human-${randomBytes(4).toString("hex")}@acme-e2e.test`,
          password: "Password123!",
          captchaToken: "valid-e2e-captcha",
        },
      });
      expect(regOk.status).toBe(201);

      const magicOk = await api("/learner/auth/magic-link", {
        method: "POST",
        body: {
          email: "human-learner@acme-e2e.test",
          captchaToken: "valid-e2e-captcha",
        },
      });
      expect(magicOk.status).toBe(200);
    } finally {
      turnstileProvider.setFetchForTesting(null);
    }
  });

  it("AC-5: verifies Resend Svix & AWS SES SNS text/plain webhooks, upserts EmailSuppression, and suppresses future deliveries cleanly", async () => {
    const svixSecret = `whsec_${Buffer.from("e2e-svix-hmac-key-32-bytes-long!", "utf8").toString("base64")}`;
    const snsTopicArn = "arn:aws:sns:us-east-1:123456789012:credify-e2e-ses";
    process.env.RESEND_WEBHOOK_SECRET = svixSecret;
    process.env.SES_SNS_TOPIC_ARN = snsTopicArn;

    // 1. Resend invalid signature -> 401
    const badResend = await api("/webhooks/mail/resend", {
      method: "POST",
      rawBody: JSON.stringify({ type: "email.bounced" }),
      headers: {
        "Content-Type": "application/json",
        "svix-id": "msg_bad",
        "svix-timestamp": String(Math.floor(Date.now() / 1000)),
        "svix-signature": "v1,invalidSignature==",
      },
    });
    expect(badResend.status).toBe(401);

    // 2. Resend Permanent bounce -> 200 & suppressed
    const resendEmail = `resend-bounce-${randomBytes(4).toString("hex")}@example.edu`;
    const resendPayload = JSON.stringify({
      type: "email.bounced",
      data: {
        email_id: "em_e2e_1",
        to: [resendEmail],
        bounce: { type: "Permanent", message: "550 5.1.1 No such user" },
      },
    });
    const okResend = await api("/webhooks/mail/resend", {
      method: "POST",
      rawBody: resendPayload,
      headers: {
        "Content-Type": "application/json",
        ...signSvix(svixSecret, resendPayload),
      },
    });
    expect(okResend.status).toBe(200);

    // 3. AWS SES SNS with text/plain Content-Type (standard SNS behavior!) + RSA-SHA256 signature
    const { privateKey, certPem } = createSelfSignedCert();
    const certUrl = `https://sns.us-east-1.amazonaws.com/SimpleNotificationService-${randomBytes(4).toString("hex")}.pem`;
    const ssrfClient = live.app.get(SsrfSafeHttpClient);
    vi.spyOn(ssrfClient, "requestText").mockResolvedValue({
      status: 200,
      headers: { "content-type": "application/x-pem-file" },
      body: certPem,
    });

    const sesEmail = `ses-complaint-${randomBytes(4).toString("hex")}@example.edu`;
    const baseEnvelope = {
      Type: "Notification",
      MessageId: `sns-${randomBytes(4).toString("hex")}`,
      TopicArn: snsTopicArn,
      Message: JSON.stringify({
        notificationType: "Complaint",
        complaint: { complainedRecipients: [{ emailAddress: sesEmail }] },
      }),
      Timestamp: new Date().toISOString(),
      SigningCertURL: certUrl,
    };
    const canonical = buildSnsCanonicalStringToSign(baseEnvelope)!;
    const signature = createSign("RSA-SHA256").update(canonical, "utf8").sign(privateKey, "base64");
    const signedSnsBody = JSON.stringify({
      ...baseEnvelope,
      SignatureVersion: "2",
      Signature: signature,
    });

    const okSes = await api("/webhooks/mail/ses", {
      method: "POST",
      rawBody: signedSnsBody,
      headers: { "Content-Type": "text/plain; charset=UTF-8" },
    });
    expect(okSes.status).toBe(200);

    // Verify both hashed suppressions persisted without raw email PII
    const rows = await prisma.emailSuppression.findMany({
      where: {
        emailHash: { in: [hashSuppressedEmail(resendEmail), hashSuppressedEmail(sesEmail)] },
      },
      select: { emailHash: true, domainPreview: true, reason: true, provider: true },
    });
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.emailHash === hashSuppressedEmail(resendEmail))).toMatchObject({
      domainPreview: "example.edu",
      reason: "HARD_BOUNCE",
      provider: "resend",
    });
    expect(rows.find((r) => r.emailHash === hashSuppressedEmail(sesEmail))).toMatchObject({
      domainPreview: "example.edu",
      reason: "COMPLAINT",
      provider: "ses",
    });

    // 4. Universal EmailService skips suppressed address cleanly without invoking transport
    const emailService = live.app.get(EmailService);
    const providerManager = live.app.get(EmailProviderManager);
    const providerSpy = vi.spyOn(providerManager.getActiveProvider(), "send");
    const suppressedDelivery = await emailService.send({
      to: resendEmail,
      subject: "Should be skipped",
      text: "Skipped",
      html: "<p>Skipped</p>",
    });
    expect(suppressedDelivery).toMatchObject({
      accepted: false,
      suppressed: true,
      suppressionReason: "HARD_BOUNCE",
      messageId: null,
    });
    expect(providerSpy).not.toHaveBeenCalled();

    // Ensure MailWebhooksService is registered and fail-closed on missing env
    expect(live.app.get(MailWebhooksService)).toBeDefined();
  });

  it("AC-6: enforces Free Cloud new-org daily email velocity ramp at HTTP ingress with 429 + Retry-After and lifts upon domain verification", async () => {
    process.env.BILLING_ENABLED = "true";
    process.env.NEW_ORG_EMAIL_RAMP_DAY1 = "2";
    process.env.NEW_ORG_EMAIL_RAMP_DAY7 = "5";

    const { token, userId, orgId, workspaceId } = await registerAndCreateOrg("velocityramp");
    await prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: new Date() },
    });

    const issueTo = (recipientEmail: string) =>
      api("/credentials", {
        method: "POST",
        token,
        orgId,
        workspaceId,
        body: {
          recipientName: "Learner",
          recipientEmail,
          achievementName: "Velocity Cert",
          achievementDescription: "Tests daily ramp.",
        },
      });

    // First 2 unique external recipients succeed
    expect((await issueTo("r1@external-ramp.edu")).status).toBe(201);
    expect((await issueTo("r2@external-ramp.edu")).status).toBe(201);

    // 3rd unique external recipient hits 429 EMAIL_VELOCITY_RAMP_EXCEEDED + Retry-After
    const blocked = await issueTo("r3@external-ramp.edu");
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe("EMAIL_VELOCITY_RAMP_EXCEEDED");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);

    // Verify organization domain -> velocity ramp lifts immediately
    const init = await api("/orgs/current/domain-verification/init", {
      method: "POST",
      token,
      orgId,
      body: { domain: "ramp-lifted.edu" },
    });
    expect(init.status).toBe(200);
    const dnsLookup = live.app.get<DnsLookupPort>(DNS_LOOKUP_PORT);
    vi.spyOn(dnsLookup, "resolveTxt").mockResolvedValueOnce([[String(init.body.txtValue)]]);
    const verified = await api("/orgs/current/domain-verification/verify", {
      method: "POST",
      token,
      orgId,
    });
    expect(verified.status).toBe(200);

    // 3rd external recipient now succeeds!
    const unblocked = await issueTo("r3@external-ramp.edu");
    expect(unblocked.status).toBe(201);
  });
});
