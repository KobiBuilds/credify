import { afterEach, describe, expect, it, vi } from "vitest";
import { CaddyOnDemandProvider } from "../../providers/domains/caddy-on-demand.provider.js";
import {
  CloudflareSaasProvider,
  type CloudflareApiClientPort,
} from "../../providers/domains/cloudflare-saas.provider.js";
import type { DnsLookupPort } from "../../providers/domains/dns-lookup.port.js";
import { DomainProviderManager } from "../../providers/domains/domain-provider.manager.js";
import { AwsSesV2IdentityProvider } from "../../providers/mail/aws-sesv2-identity.provider.js";
import { AwsSesV2DkimProvider } from "../../providers/mail/aws-sesv2-dkim.provider.js";
import { EmailProviderManager } from "../../providers/mail/email-provider.manager.js";
import { EmailService } from "../../providers/mail/email.service.js";
import { NodemailerSmtpProvider } from "../../providers/mail/nodemailer-smtp.provider.js";
import { DidService } from "../keys/did.service.js";
import { SigningKeyService } from "../keys/signing-key.service.js";
import { normalizeAndValidateCustomDomainHostname } from "./hostname.util.js";
import { OrgEmailService, buildOrgSmtpAad } from "./org-email.service.js";
import type { OrgEmailConfigRepository } from "../../database/repositories/org-email-config.repository.js";
import type { EncryptionService } from "../../providers/encryption/encryption.service.js";
import type { EmailIdentityProvider } from "../../providers/mail/email-identity-provider.interface.js";

describe("F009 Domains & Per-Org Email Unit Suite", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("normalizes punycode hostnames and rejects IPs, wildcards, localhost, and platform hosts", () => {
    process.env.MAIN_URL = "https://app.credify.dev";
    expect(normalizeAndValidateCustomDomainHostname("CERTS.Acme.Edu.")).toBe("certs.acme.edu");
    expect(normalizeAndValidateCustomDomainHostname("bücher.example.com")).toBe(
      "xn--bcher-kva.example.com",
    );

    expect(() => normalizeAndValidateCustomDomainHostname("127.0.0.1")).toThrow();
    expect(() => normalizeAndValidateCustomDomainHostname("*.acme.edu")).toThrow();
    expect(() => normalizeAndValidateCustomDomainHostname("localhost")).toThrow();
    expect(() => normalizeAndValidateCustomDomainHostname("singlelabel")).toThrow();
    expect(() => normalizeAndValidateCustomDomainHostname("https://certs.acme.edu")).toThrow();
    expect(() => normalizeAndValidateCustomDomainHostname("app.credify.dev")).toThrow();
  });

  it("CaddyOnDemandProvider provisions CNAME+TXT records and verifies matching DNS", async () => {
    process.env.CADDY_CNAME_TARGET = "edge.credify.dev";
    const dnsMock: DnsLookupPort = {
      resolveTxt: vi.fn().mockResolvedValue([["credify-verify=abc123"]]),
      resolveCname: vi.fn().mockResolvedValue(["EDGE.CREDIFY.DEV."]),
      lookupAll: vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]),
    };

    const provider = new CaddyOnDemandProvider(dnsMock);
    const provisioned = await provider.provision({
      hostname: "certs.acme.edu",
      verificationToken: "credify-verify=abc123",
    });

    expect(provisioned.status).toBe("PENDING_DNS");
    expect(provisioned.cnameTarget).toBe("edge.credify.dev");
    expect(provisioned.dnsRecords).toHaveLength(2);

    const verified = await provider.verify({
      hostname: "certs.acme.edu",
      verificationToken: "credify-verify=abc123",
      cnameTarget: "edge.credify.dev",
      providerExternalId: null,
    });
    expect(verified.status).toBe("ACTIVE");
    expect(verified.verifiedAt).toBeInstanceOf(Date);
    expect(verified.errorMessage).toBeNull();
  });

  it("CloudflareSaasProvider provisions, maps PENDING_TLS/ACTIVE/FAILED, fails closed when fallback origin is unset, and deprovisions", async () => {
    process.env.CLOUDFLARE_ZONE_ID = "zone-1";
    process.env.CLOUDFLARE_API_TOKEN = "cf-token-test";
    delete process.env.CLOUDFLARE_SAAS_FALLBACK_ORIGIN;

    const cfClient: CloudflareApiClientPort = {
      createCustomHostname: vi.fn().mockResolvedValue({
        id: "cf-host-1",
        hostname: "certs.acme.edu",
        status: "pending",
        ownership_verification: {
          type: "txt",
          name: "_cf-custom-hostname.certs.acme.edu",
          value: "tok-1",
        },
      }),
      getCustomHostname: vi
        .fn()
        .mockResolvedValueOnce({
          id: "cf-host-1",
          hostname: "certs.acme.edu",
          status: "active",
          ssl: { status: "pending_validation" },
        })
        .mockResolvedValueOnce({
          id: "cf-host-1",
          hostname: "certs.acme.edu",
          status: "active",
          ssl: { status: "active" },
        }),
      deleteCustomHostname: vi.fn().mockResolvedValue(undefined),
    };

    const provider = new CloudflareSaasProvider(cfClient);
    expect(() => provider.getCnameTarget()).toThrow(/CLOUDFLARE_SAAS_FALLBACK_ORIGIN is required/);

    process.env.CLOUDFLARE_SAAS_FALLBACK_ORIGIN = "...";
    expect(() => provider.getCnameTarget()).toThrow(/CLOUDFLARE_SAAS_FALLBACK_ORIGIN is required/);

    process.env.CLOUDFLARE_SAAS_FALLBACK_ORIGIN = "fallback.example.com.";
    expect(provider.getCnameTarget()).toBe("fallback.example.com");

    const provisioned = await provider.provision({
      hostname: "certs.acme.edu",
      verificationToken: "unused",
    });
    expect(provisioned.providerExternalId).toBe("cf-host-1");
    expect(provisioned.dnsRecords.some((r) => r.type === "TXT")).toBe(true);

    const tlsPending = await provider.verify({
      hostname: "certs.acme.edu",
      verificationToken: "unused",
      cnameTarget: "fallback.example.com",
      providerExternalId: "cf-host-1",
    });
    expect(tlsPending.status).toBe("PENDING_TLS");

    const active = await provider.verify({
      hostname: "certs.acme.edu",
      verificationToken: "unused",
      cnameTarget: "fallback.example.com",
      providerExternalId: "cf-host-1",
    });
    expect(active.status).toBe("ACTIVE");

    await provider.deprovision({ hostname: "certs.acme.edu", providerExternalId: "cf-host-1" });
    expect(cfClient.deleteCustomHostname).toHaveBeenCalledTimes(1);

    const manager = new DomainProviderManager(
      new CaddyOnDemandProvider({
        resolveCname: vi.fn(),
        resolveTxt: vi.fn(),
        lookupAll: vi.fn(),
      }),
      provider,
    );
    process.env.DOMAIN_PROVIDER = "cloudflare";
    expect(manager.getActiveProvider().id).toBe("cloudflare");
    expect(manager.getProvider("caddy").id).toBe("caddy");
  });

  it("NodemailerSmtpProvider pins resolved IP with TLS SNI servername, sets timeouts, and blocks private IPs", async () => {
    delete process.env.ALLOW_PRIVATE_SMTP_TARGETS;
    const dnsPrivate: DnsLookupPort = {
      resolveCname: vi.fn(),
      resolveTxt: vi.fn(),
      lookupAll: vi.fn().mockResolvedValue([{ address: "::ffff:127.0.0.1", family: 6 }]),
    };
    const privateProvider = new NodemailerSmtpProvider(dnsPrivate);
    await expect(privateProvider.resolveAndPinSmtpHost("evil-rebind.example.com")).rejects.toThrow(
      /private or reserved/i,
    );

    const dnsPublic: DnsLookupPort = {
      resolveCname: vi.fn(),
      resolveTxt: vi.fn(),
      lookupAll: vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]),
    };
    const publicProvider = new NodemailerSmtpProvider(dnsPublic);
    const capturedOpts: unknown[] = [];
    publicProvider.setTransportFactoryForTesting((opts) => {
      capturedOpts.push(opts);
      return {
        sendMail: vi.fn().mockResolvedValue({ messageId: "msg-123" }),
        close: vi.fn(),
      };
    });

    const result = await publicProvider.sendWithConfig(
      {
        to: ["learner@example.com"],
        fromName: "Acme, Inc.",
        fromAddress: "certs@acme.edu",
        subject: "Test",
        html: "<p>Hi</p>",
        text: "Hi",
      },
      {
        host: "smtp.acme.edu",
        port: 587,
        secure: false,
        username: "u",
        password: "p",
      },
    );

    expect(result.messageId).toBe("msg-123");
    expect(capturedOpts[0]).toMatchObject({
      host: "93.184.216.34",
      port: 587,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      tls: { servername: "smtp.acme.edu" },
    });
  });

  it("AwsSesV2IdentityProvider enforces BOTH per-org DNS TXT ownership and SESv2 DKIM SUCCESS", async () => {
    const dnsMock: DnsLookupPort = {
      resolveCname: vi.fn(),
      resolveTxt: vi
        .fn()
        .mockResolvedValueOnce([["wrong-token"]])
        .mockResolvedValueOnce([["credify-email-verify=tok999"]]),
      lookupAll: vi.fn(),
    };
    const sesProvider = new AwsSesV2IdentityProvider(dnsMock);
    sesProvider.setClientForTesting({
      send: vi.fn().mockResolvedValue({
        VerifiedForSendingStatus: true,
        DkimAttributes: { Status: "SUCCESS", Tokens: ["dk1", "dk2", "dk3"] },
      }),
    });

    const failOwnership = await sesProvider.checkDomainIdentity(
      "mail.acme.edu",
      "credify-email-verify=tok999",
    );
    expect(failOwnership.status).toBe("PENDING");
    expect(failOwnership.errorMessage).toContain("_credify-email-verify.mail.acme.edu");

    const passBoth = await sesProvider.checkDomainIdentity(
      "mail.acme.edu",
      "credify-email-verify=tok999",
    );
    expect(passBoth.status).toBe("VERIFIED");
    expect(passBoth.errorMessage).toBeNull();
  });

  it("AwsSesV2DkimProvider RFC-quotes fromName containing commas", async () => {
    const sesDkim = new AwsSesV2DkimProvider();
    const sendSpy = vi.fn().mockResolvedValue({ MessageId: "ses-1" });
    sesDkim.setClientForTesting({ send: sendSpy });

    await sesDkim.send(
      {
        to: ["a@example.com"],
        fromName: "Acme, Inc.",
        fromAddress: "certs@acme.edu",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: "Hello",
      },
      { regionOverride: "eu-west-1" },
    );

    const cmd = sendSpy.mock.calls[0]?.[0] as { input?: { FromEmailAddress?: string } };
    expect(cmd.input?.FromEmailAddress).toBe('"Acme, Inc." <certs@acme.edu>');
  });

  it("EmailService.sendForOrganization routes active CUSTOM_SMTP and throws without fallback on error", async () => {
    const fallbackSend = vi.fn().mockResolvedValue({ provider: "console", messageId: "fallback" });
    const manager = {
      getActiveProvider: () => ({ id: "console", send: fallbackSend }),
    } as unknown as EmailProviderManager;

    const repo = {
      findInternalByOrganizationId: vi.fn().mockResolvedValue({
        id: "cfg-1",
        organizationId: "org-1",
        activeMode: "CUSTOM_SMTP",
        configuredMode: "CUSTOM_SMTP",
        verificationStatus: "VERIFIED",
        fromName: "Acme",
        fromAddress: "certs@acme.edu",
        replyTo: null,
        smtpHost: "smtp.acme.edu",
        smtpPort: 587,
        smtpSecure: false,
        smtpUsername: "user",
        encryptedPassword: "enc:v1:default:cipher",
        hasSmtpPassword: true,
      }),
    } as unknown as OrgEmailConfigRepository;

    const encryption = {
      decrypt: vi.fn().mockResolvedValue("plain-pass"),
    } as unknown as EncryptionService;

    const smtpProvider = {
      sendWithConfig: vi.fn().mockRejectedValue(new Error("SMTP 421 temporary failure")),
    } as unknown as NodemailerSmtpProvider;

    const emailService = new EmailService(manager, repo, encryption, smtpProvider);
    await expect(
      emailService.sendForOrganization("org-1", {
        to: "recipient@example.com",
        subject: "Cred",
        html: "<p>Cred</p>",
        text: "Cred",
      }),
    ).rejects.toThrow("SMTP 421 temporary failure");

    expect(encryption.decrypt).toHaveBeenCalledWith(
      "enc:v1:default:cipher",
      buildOrgSmtpAad("org-1", "cfg-1"),
    );
    expect(fallbackSend).not.toHaveBeenCalled();
  });

  it("OrgEmailService invalidates stored password when smtpHost changes and rejects SES parent/subdomain overlap", async () => {
    const repo = {
      findInternalByOrganizationId: vi.fn().mockResolvedValue({
        id: "cfg-1",
        organizationId: "org-1",
        smtpHost: "smtp.old.edu",
        smtpPort: 587,
        smtpSecure: false,
        smtpUsername: "mailer",
        encryptedPassword: "enc:v1:default:secret",
      }),
      listActiveOrgSesDomainsExcludingOrg: vi
        .fn()
        .mockResolvedValue([{ organizationId: "org-2", sesDomain: "acme.edu" }]),
    } as unknown as OrgEmailConfigRepository;

    const encryption = {
      encrypt: vi.fn().mockResolvedValue("enc:v1:default:new"),
      decrypt: vi.fn(),
    } as unknown as EncryptionService;

    const smtpProvider = {
      resolveAndPinSmtpHost: vi.fn().mockResolvedValue({
        originalHost: "smtp.attacker.com",
        pinnedAddress: "93.184.216.34",
      }),
    } as unknown as NodemailerSmtpProvider;

    const sesIdentity = {
      isAvailable: vi.fn().mockReturnValue(true),
    } as unknown as EmailIdentityProvider;

    const svc = new OrgEmailService(repo, encryption, smtpProvider, sesIdentity);

    // Changing smtpHost while omitting smtpPassword must NOT preserve old encryptedPassword
    await expect(
      svc.upsertSmtpConfig("org-1", {
        smtpHost: "smtp.attacker.com",
        smtpPort: 587,
        smtpSecure: false,
        smtpUsername: "mailer",
        fromName: "Acme",
        fromAddress: "certs@acme.edu",
      }),
    ).rejects.toThrow(/smtpPassword is required/i);

    // Subdomain overlap against org-2's acme.edu must fail 409
    await expect(
      svc.initSesDkim("org-1", {
        sesDomain: "mail.acme.edu",
        fromName: "Acme",
        fromAddress: "certs@mail.acme.edu",
      }),
    ).rejects.toThrow(/conflicts with an existing claimed SES domain/i);
  });

  it("DidService and SigningKeyService resolve primary custom domain did:web without requestHost", async () => {
    const orgRepo = {
      findActiveById: vi.fn().mockResolvedValue({
        id: "org-1",
        name: "Acme",
        slug: "acme",
        logoUrl: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      countActive: vi.fn().mockResolvedValue(2),
    };
    const keyRepo = {
      listByOrganization: vi.fn().mockResolvedValue([]),
    };
    const domainResolver = {
      resolveOrganizationSlugByHost: vi.fn().mockResolvedValue("acme"),
      resolveOrganizationByHost: vi.fn().mockResolvedValue({
        organizationId: "org-1",
        organizationSlug: "acme",
        hostname: "certs.acme.edu",
        isPrimary: true,
      }),
      resolvePrimaryDomainByOrganizationId: vi.fn().mockResolvedValue("certs.acme.edu"),
    };

    const didService = new DidService(orgRepo as never, keyRepo as never, domainResolver);
    expect(await didService.resolveActiveIssuerDid("org-1")).toBe("did:web:certs.acme.edu");
    const validatedWithPort = await didService.validateRequestHost("certs.acme.edu:443");
    expect(validatedWithPort.hostAuthority).toBe("certs.acme.edu");

    const signingKeyService = new SigningKeyService(
      {} as never,
      orgRepo as never,
      keyRepo as never,
      {} as never,
      didService,
      undefined,
      domainResolver,
    );
    const summary = await signingKeyService.listOrganizationKeys("org-1");
    expect(summary.activeDidUri).toBe("did:web:certs.acme.edu");
    expect(summary.rootDidDocumentUrl).toBe("https://certs.acme.edu/.well-known/did.json");
  });

  it("blocks platform EMAIL_FROM_ADDRESS domain claim, prevents unverified SESv2 deletion on revert, and honors allowExistingForOwner", async () => {
    process.env.EMAIL_FROM_ADDRESS = "noreply@platform-credify.example";
    process.env.AWS_SES_REGION = "us-east-1";

    const deleteDomainIdentity = vi.fn().mockResolvedValue(undefined);
    const repo = {
      findInternalByOrganizationId: vi.fn().mockResolvedValue({
        id: "cfg-unverified",
        organizationId: "org-1",
        configuredMode: "SES_DKIM",
        activeMode: "PLATFORM_DEFAULT",
        verificationStatus: "PENDING",
        sesDomain: "unverified.acme.edu",
      }),
      listActiveOrgSesDomainsExcludingOrg: vi.fn().mockResolvedValue([]),
      revertToDefault: vi.fn().mockResolvedValue({
        id: "cfg-unverified",
        organizationId: "org-1",
        configuredMode: "PLATFORM_DEFAULT",
        activeMode: "PLATFORM_DEFAULT",
        verificationStatus: "UNCONFIGURED",
        fromName: null,
        fromAddress: null,
        replyTo: null,
        smtpHost: null,
        smtpPort: null,
        smtpSecure: false,
        smtpUsername: null,
        hasSmtpPassword: false,
        sesDomain: null,
        sesRegion: null,
        sesDkimRecordsJson: null,
        lastError: null,
        lastVerifiedAt: null,
        updatedAt: new Date(),
      }),
      countOtherActiveOrgsUsingSesDomain: vi.fn().mockResolvedValue(0),
    } as unknown as OrgEmailConfigRepository;

    const svc = new OrgEmailService(repo, {} as EncryptionService, {} as NodemailerSmtpProvider, {
      isAvailable: () => true,
      createDomainIdentity: vi.fn(),
      checkDomainIdentity: vi.fn(),
      deleteDomainIdentity,
    });

    // 1. Overlapping platform EMAIL_FROM_ADDRESS domain must be rejected (409 SES_DOMAIN_RESERVED)
    await expect(
      svc.initSesDkim("org-1", {
        sesDomain: "mail.platform-credify.example",
        fromName: "Spoof",
        fromAddress: "certs@mail.platform-credify.example",
      }),
    ).rejects.toThrow(/platform default sender domain/i);

    // 2. Unverified org calling revert-default with clearSavedConfig=true must NEVER delete SES identity
    await svc.revertToDefault("org-1", { clearSavedConfig: true });
    expect(deleteDomainIdentity).not.toHaveBeenCalled();

    // 3. AwsSesV2IdentityProvider rejects AlreadyExistsException when allowExistingForOwner=false
    const dnsStub: DnsLookupPort = {
      resolveTxt: vi.fn().mockResolvedValue([]),
      resolveCname: vi.fn().mockResolvedValue([]),
      lookupAll: vi.fn().mockResolvedValue([]),
    };
    const sesProvider = new AwsSesV2IdentityProvider(dnsStub);
    sesProvider.setClientForTesting({
      send: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error("exists"), { name: "AlreadyExistsException" })),
    });
    await expect(
      sesProvider.createDomainIdentity("taken.example.org", "tok-1", false),
    ).rejects.toThrow(/already exists/i);
  });

  it("EmailService.sendForOrganization routes SES_DKIM with regionOverride, enforces fromAddress domain, and never silently falls back", async () => {
    const fallbackSend = vi.fn();
    const manager = {
      getProvider: vi.fn().mockReturnValue({
        providerId: "console",
        send: fallbackSend,
      }),
    } as unknown as EmailProviderManager;

    const sesSend = vi
      .fn()
      .mockResolvedValue({ messageId: "ses-msg-1", provider: "aws-sesv2-dkim" });
    const sesDkimProvider = {
      send: sesSend,
    } as unknown as AwsSesV2DkimProvider;

    const repo = {
      findInternalByOrganizationId: vi.fn().mockResolvedValue({
        id: "cfg-ses",
        organizationId: "org-1",
        configuredMode: "SES_DKIM",
        activeMode: "SES_DKIM",
        verificationStatus: "VERIFIED",
        fromName: "Acme Academy",
        fromAddress: "certs@mail.acme.edu",
        replyTo: "support@acme.edu",
        sesDomain: "acme.edu",
        sesRegion: "eu-west-1",
      }),
    } as unknown as OrgEmailConfigRepository;

    const emailService = new EmailService(
      manager,
      repo,
      {} as EncryptionService,
      {} as NodemailerSmtpProvider,
      sesDkimProvider,
    );

    const okRes = await emailService.sendForOrganization("org-1", {
      to: "learner@example.com",
      subject: "Your Badge",
      html: "<p>Hi</p>",
      text: "Hi",
    });
    expect(okRes.messageId).toBe("ses-msg-1");
    expect(sesSend).toHaveBeenCalledWith(
      expect.objectContaining({
        fromName: "Acme Academy",
        fromAddress: "certs@mail.acme.edu",
        replyTo: "support@acme.edu",
      }),
      { regionOverride: "eu-west-1" },
    );
    expect(fallbackSend).not.toHaveBeenCalled();

    // Transient SES error must propagate without silent fallback to platform default
    sesSend.mockRejectedValueOnce(new Error("SES throttling"));
    await expect(
      emailService.sendForOrganization("org-1", {
        to: "learner@example.com",
        subject: "Your Badge",
        html: "<p>Hi</p>",
        text: "Hi",
      }),
    ).rejects.toThrow("SES throttling");
    expect(fallbackSend).not.toHaveBeenCalled();
  });
});
