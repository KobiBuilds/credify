import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { ConsoleAuthMailer } from "./console-auth.mailer.js";
import { ConsoleEmailProvider } from "./console-email.provider.js";
import { NodemailerSmtpProvider } from "./nodemailer-smtp.provider.js";
import { ResendEmailProvider } from "./resend-email.provider.js";
import { AwsSesV2DkimProvider } from "./aws-sesv2-dkim.provider.js";
import { EmailProviderManager } from "./email-provider.manager.js";
import { EmailService } from "./email.service.js";

describe("EmailService", () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  let consoleProvider: ConsoleEmailProvider;
  let nodemailerProvider: NodemailerSmtpProvider;
  let resendProvider: ResendEmailProvider;
  let sesProvider: AwsSesV2DkimProvider;
  let service: EmailService;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.EMAIL_PROVIDER = "console";
    process.env.EMAIL_FROM_NAME = "Credify";
    process.env.EMAIL_FROM_ADDRESS = "credentials@example.com";

    consoleProvider = new ConsoleEmailProvider();
    nodemailerProvider = new NodemailerSmtpProvider();
    resendProvider = new ResendEmailProvider();
    sesProvider = new AwsSesV2DkimProvider();
    service = new EmailService(
      new EmailProviderManager(consoleProvider, nodemailerProvider, resendProvider, sesProvider),
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
    nodemailerProvider.setTransportFactoryForTesting(null);
    sesProvider.setClientForTesting(null);
    vi.restoreAllMocks();
  });

  it("dispatches through ConsoleEmailProvider and strips CR/LF header injection (AC-4)", async () => {
    const logSpy = vi.spyOn(
      (consoleProvider as unknown as { logger: { log: (m: string) => void } }).logger,
      "log",
    );

    const result = await service.send({
      to: "alice@example.com\r\nBcc: evil@attacker.com",
      subject: "Welcome\r\nX-Injected: bad",
      html: "<p>Hello</p>",
      text: "Hello",
      attachments: [
        {
          filename: "badge.png",
          content: Buffer.from("binary-bytes"),
          contentType: "image/png",
        },
      ],
    });

    expect(result.provider).toBe("console");
    expect(logSpy).toHaveBeenCalledTimes(1);
    const logged = logSpy.mock.calls[0]?.[0] ?? "";
    expect(logged).not.toContain("\r");
    expect(logged).not.toContain("\n");
    expect(logged).not.toContain("binary-bytes");

    // Empty env values must fall back to defaults instead of blank sender headers
    process.env.EMAIL_FROM_NAME = "";
    process.env.EMAIL_FROM_ADDRESS = "   ";
    await service.send({
      to: "alice@example.com",
      subject: "Fallback Sender",
      html: "<p>Hi</p>",
      text: "Hi",
    });
    const fallbackLogged = logSpy.mock.calls[1]?.[0] ?? "";
    expect(fallbackLogged).toContain('"from":"Credify <credentials@example.com>"');
  });

  it("dispatches through NodemailerSmtpProvider (AC-4)", async () => {
    process.env.EMAIL_PROVIDER = "nodemailer";
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.SMTP_PORT = "587";
    process.env.SMTP_SECURE = "false";
    process.env.SMTP_USER = "smtp-user";
    process.env.SMTP_PASS = "smtp-pass";

    const sendMail = vi.fn().mockResolvedValue({ messageId: "<smtp-msg-1@example.com>" });
    const close = vi.fn();
    const factory = vi.fn().mockReturnValue({ sendMail, close });
    nodemailerProvider.setTransportFactoryForTesting(factory);

    const res = await service.send({
      to: "bob@example.com",
      subject: "SMTP Test",
      html: "<b>Hi</b>",
      text: "Hi",
      fromName: "Acme\r\nBcc: evil@attacker.test",
    });

    expect(res).toEqual({
      provider: "nodemailer",
      messageId: "<smtp-msg-1@example.com>",
      accepted: true,
    });
    expect(factory).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.example.com",
        port: 587,
        secure: false,
        requireTLS: true,
        disableFileAccess: true,
        disableUrlAccess: true,
        auth: { user: "smtp-user", pass: "smtp-pass" },
      }),
    );
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
    );
    const sentFrom = String(sendMail.mock.calls[0]?.[0]?.from ?? "");
    expect(sentFrom).not.toMatch(/[\r\n\0]/);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("dispatches through ResendEmailProvider using native fetch without leaking API key (AC-4)", async () => {
    process.env.EMAIL_PROVIDER = "resend";
    process.env.RESEND_API_KEY = "resend-unit-api-key";

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "email_resend_123" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await service.send({
      to: ["carol@example.com"],
      subject: "Credential Issued",
      html: "<p>Congrats</p>",
      text: "Congrats",
      attachments: [
        {
          filename: "cert.pdf",
          content: Buffer.from("pdf-data"),
          contentType: "application/pdf",
        },
      ],
    });

    expect(res).toEqual({
      provider: "resend",
      messageId: "email_resend_123",
      accepted: true,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer resend-unit-api-key",
        }),
      }),
    );

    // Non-2xx error never leaks RESEND_API_KEY
    fetchMock.mockResolvedValueOnce(
      new Response("Unauthorized resend-unit-api-key", { status: 401 }),
    );
    await expect(
      service.send({ to: "carol@example.com", subject: "Fail", html: "x", text: "x" }),
    ).rejects.toThrow(/status 401.*\[REDACTED\]/);
  });

  it("dispatches Simple and Raw MIME messages through AwsSesV2DkimProvider (AC-4)", async () => {
    process.env.EMAIL_PROVIDER = "ses";
    process.env.AWS_SES_REGION = "us-east-1";

    const sentCommands: SendEmailCommand[] = [];
    sesProvider.setClientForTesting({
      send: vi.fn(async (cmd) => {
        sentCommands.push(cmd);
        return { MessageId: `ses-${sentCommands.length}` };
      }),
    });

    const simpleRes = await service.send({
      to: "dave@example.com",
      subject: "Simple Email",
      html: "<p>Simple</p>",
      text: "Simple",
    });
    expect(simpleRes).toEqual({ provider: "ses", messageId: "ses-1", accepted: true });
    expect(sentCommands[0]?.input.Content?.Simple).toBeDefined();

    const rawRes = await service.send({
      to: "dave@example.com",
      subject: "Raw Email",
      html: "<p>Raw</p>",
      text: "Raw",
      headers: { "X-Credify-Org": "org-1" },
      attachments: [
        {
          filename: "badge.png",
          content: Buffer.from("png-bytes"),
          contentType: "image/png",
        },
      ],
    });
    expect(rawRes).toEqual({ provider: "ses", messageId: "ses-2", accepted: true });
    const rawData = sentCommands[1]?.input.Content?.Raw?.Data;
    expect(rawData).toBeDefined();
    const mimeStr = Buffer.from(rawData!).toString("utf8");
    expect(mimeStr).toContain("X-Credify-Org: org-1");
    expect(mimeStr).toContain('filename="badge.png"');
  });

  it("implements AuthMailerPort with HTML escaping on password reset and org invite emails (AC-4)", async () => {
    const sendSpy = vi.spyOn(service, "send");

    await service.sendPasswordResetEmail({
      to: "alice@example.com",
      recipientName: '<script>alert("xss")</script>',
      resetUrl: "https://app.example.com/reset?token=abc&x=1",
      expiresAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "alice@example.com",
        html: expect.stringContaining("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"),
      }),
    );

    await service.sendOrgInviteEmail({
      to: "bob@example.com",
      organizationName: "Acme <Corp>",
      invitedByName: "Alice & Bob",
      roleName: "Member",
      inviteUrl: "https://app.example.com/invites/accept?token=tok",
      expiresAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: "bob@example.com",
        html: expect.stringContaining("Acme &lt;Corp&gt;"),
      }),
    );
  });

  it("omits raw URLs and textPreview in console mailers when NODE_ENV=production (SEC-L1)", async () => {
    process.env.NODE_ENV = "production";
    const emailLogSpy = vi
      .spyOn((consoleProvider as unknown as { logger: { log: (m: string) => void } }).logger, "log")
      .mockImplementation(() => undefined);

    await service.send({
      to: "alice@example.com",
      subject: "Magic Link",
      html: "<p>Click</p>",
      text: "Verify at https://app.example.com/backpack/verify?token=secret_magic_123",
    });

    const emailLogged = emailLogSpy.mock.calls[0]?.[0] ?? "";
    expect(emailLogged).toContain('"textPreviewRedacted":true');
    expect(emailLogged).not.toContain("secret_magic_123");

    const authMailer = new ConsoleAuthMailer();
    const authLogSpy = vi
      .spyOn((authMailer as unknown as { logger: { log: (m: string) => void } }).logger, "log")
      .mockImplementation(() => undefined);

    await authMailer.sendPasswordResetEmail({
      to: "alice@example.com",
      recipientName: "Alice",
      resetUrl: "https://app.example.com/reset-password?token=secret_reset_999",
      expiresAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    await authMailer.sendOrgInviteEmail({
      to: "bob@example.com",
      organizationName: "Acme",
      invitedByName: "Alice",
      roleName: "MEMBER",
      inviteUrl: "https://app.example.com/invites/accept?token=secret_invite_888",
      expiresAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    expect(authLogSpy.mock.calls[0]?.[0]).toContain('"resetUrlRedacted":true');
    expect(authLogSpy.mock.calls[0]?.[0]).not.toContain("secret_reset_999");
    expect(authLogSpy.mock.calls[1]?.[0]).toContain('"inviteUrlRedacted":true');
    expect(authLogSpy.mock.calls[1]?.[0]).not.toContain("secret_invite_888");
  });

  it("enforces requireTLS on public tenant SMTP hosts while allowing plaintext loopback when enabled (SEC-L2)", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "<tenant-1@example.com>" });
    const close = vi.fn();
    const factory = vi.fn().mockReturnValue({ sendMail, close });
    const pinnedProvider = new NodemailerSmtpProvider({
      lookupAll: vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]),
      resolveCname: vi.fn().mockResolvedValue([]),
      resolveTxt: vi.fn().mockResolvedValue([]),
    });
    pinnedProvider.setTransportFactoryForTesting(factory);

    await pinnedProvider.sendWithConfig(
      {
        to: ["learner@example.com"],
        fromName: "Acme",
        fromAddress: "certs@acme.edu",
        subject: "Cert",
        html: "<p>Hi</p>",
        text: "Hi",
      },
      { host: "smtp.acme.edu", port: 587, secure: false },
    );

    expect(factory).toHaveBeenLastCalledWith(
      expect.objectContaining({
        host: "93.184.216.34",
        secure: false,
        requireTLS: true,
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
    );

    process.env.ALLOW_PRIVATE_SMTP_TARGETS = "true";
    await pinnedProvider.sendWithConfig(
      {
        to: ["learner@example.com"],
        fromName: "Acme",
        fromAddress: "certs@acme.edu",
        subject: "Cert",
        html: "<p>Hi</p>",
        text: "Hi",
      },
      { host: "127.0.0.1", port: 1025, secure: false },
    );

    expect(factory).toHaveBeenLastCalledWith(
      expect.objectContaining({
        host: "127.0.0.1",
        secure: false,
        requireTLS: false,
      }),
    );
  });

  it("falls back to platform default sender when customEmail entitlement is disabled (F034)", async () => {
    const findInternalByOrganizationId = vi.fn().mockResolvedValue({
      activeMode: "CUSTOM_SMTP",
      verificationStatus: "VERIFIED",
      fromName: "Acme Custom",
      fromAddress: "certs@acme.edu",
      smtpHost: "smtp.acme.edu",
      smtpPort: 587,
      smtpSecure: false,
    });
    const gatedEmailService = new EmailService(
      new EmailProviderManager(consoleProvider, nodemailerProvider, resendProvider, sesProvider),
      { findInternalByOrganizationId } as never,
      undefined,
      nodemailerProvider,
      sesProvider,
      undefined,
      {
        isBillingEnabled: vi.fn().mockReturnValue(true),
        getEffectiveEntitlements: vi.fn().mockResolvedValue({ customEmail: false }),
      },
    );

    const res = await gatedEmailService.sendForOrganization("org-downgraded", {
      to: "learner@acme.edu",
      subject: "Downgraded Sender Test",
      html: "<p>Hello</p>",
      text: "Hello",
    });

    expect(res.provider).toBe("console");
    expect(findInternalByOrganizationId).not.toHaveBeenCalled();
  });

  it("sends HTML-escaped password changed/set security alert emails with non-tokenized forgotPasswordUrl (F038 AC-7)", async () => {
    const sendSpy = vi.spyOn(service, "send");
    const occurredAt = new Date("2026-12-27T10:00:00.000Z");

    await service.sendPasswordChangedEmail({
      to: "alice@example.com",
      recipientName: 'Alice <img src=x onerror="alert(1)">',
      action: "changed",
      forgotPasswordUrl: "https://app.example.com/forgot-password",
      occurredAt,
    });

    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: "alice@example.com",
        subject: "Your Credify password was changed",
        html: expect.stringContaining("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"),
        text: expect.stringContaining("https://app.example.com/forgot-password"),
      }),
    );

    await service.sendPasswordChangedEmail({
      to: "alice@example.com",
      recipientName: "Alice",
      action: "set",
      forgotPasswordUrl: "https://app.example.com/forgot-password",
      occurredAt,
    });

    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        subject: "A password was added to your Credify account",
        html: expect.stringContaining("https://app.example.com/forgot-password"),
      }),
    );

    const authMailer = new ConsoleAuthMailer();
    const authLogSpy = vi
      .spyOn((authMailer as unknown as { logger: { log: (m: string) => void } }).logger, "log")
      .mockImplementation(() => undefined);
    await authMailer.sendPasswordChangedEmail({
      to: "alice@example.com",
      recipientName: "Alice",
      action: "changed",
      forgotPasswordUrl: "https://app.example.com/forgot-password",
      occurredAt,
    });
    expect(authLogSpy.mock.calls[0]?.[0]).toContain('"event":"auth.password_changed_email"');
    expect(authLogSpy.mock.calls[0]?.[0]).toContain('"action":"changed"');
  });
});
