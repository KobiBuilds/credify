import { BadRequestException, UnauthorizedException } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LmsConnectorService } from "./lms-connector.service.js";

describe("LmsConnectorService (SEC-L3 deep-link jti, origin pinning & error sanitization)", () => {
  const originalJwtSecret = process.env.JWT_SECRET;
  let service: LmsConnectorService;
  let lmsRepository: {
    findRegistrationByIdInWorkspace: ReturnType<typeof vi.fn>;
    findActiveRegistrationInternalById: ReturnType<typeof vi.fn>;
    findActiveRuleWithRegistrationForWebhook: ReturnType<typeof vi.fn>;
    listRulesInWorkspace: ReturnType<typeof vi.fn>;
    createRule: ReturnType<typeof vi.fn>;
    findEventByRuleAndUser: ReturnType<typeof vi.fn>;
    createEvent: ReturnType<typeof vi.fn>;
    finalizeEvent: ReturnType<typeof vi.fn>;
  };
  let templateRepository: {
    listInWorkspace: ReturnType<typeof vi.fn>;
    findActiveByIdInWorkspace: ReturnType<typeof vi.fn>;
  };
  let encryptionService: {
    encrypt: ReturnType<typeof vi.fn>;
    decrypt: ReturnType<typeof vi.fn>;
  };
  let lmsProviderManager: {
    getProvider: ReturnType<typeof vi.fn>;
  };

  const baseRegistration = {
    id: "reg-1",
    organizationId: "org-1",
    workspaceId: "ws-1",
    name: "Acme Canvas",
    provider: "canvas",
    issuer: "https://canvas.instructure.com",
    clientId: "client-1",
    deploymentId: "dep-1",
    authLoginUrl: "https://canvas.instructure.com/api/lti/authorize_redirect",
    authTokenUrl: "https://canvas.instructure.com/login/oauth2/token",
    jwksUrl: "https://canvas.instructure.com/api/lti/security/jwks",
    platformInstanceOrigin: "https://acme.instructure.com",
    toolKeyKid: "kid-1",
    encryptedToolPrivateKey: "enc:v1:key",
    isActive: true,
  };

  beforeEach(() => {
    process.env.JWT_SECRET = "test-jwt-secret-for-lti-deep-link-jti-verification-32chars";
    lmsRepository = {
      findRegistrationByIdInWorkspace: vi.fn().mockResolvedValue(baseRegistration),
      findActiveRegistrationInternalById: vi.fn().mockResolvedValue(baseRegistration),
      findActiveRuleWithRegistrationForWebhook: vi.fn(),
      listRulesInWorkspace: vi.fn().mockResolvedValue([]),
      createRule: vi.fn().mockResolvedValue({
        id: "rule-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        registrationId: "reg-1",
        templateId: "tpl-1",
        contextId: "course-1",
        contextTitle: "CS101",
        resourceLinkId: null,
        minimumScorePct: null,
        agsLineItemUrl: null,
        isTest: false,
        sendRecipientEmail: true,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findEventByRuleAndUser: vi.fn().mockResolvedValue(null),
      createEvent: vi.fn().mockResolvedValue({ id: "ev-row-1" }),
      finalizeEvent: vi.fn().mockResolvedValue(undefined),
    };
    templateRepository = {
      listInWorkspace: vi.fn().mockResolvedValue([]),
      findActiveByIdInWorkspace: vi.fn().mockResolvedValue({
        id: "tpl-1",
        name: "CS Cert",
        defaultAchievementName: "CS101",
      }),
    };
    encryptionService = {
      encrypt: vi.fn().mockResolvedValue("enc:v1:wh"),
      decrypt: vi.fn().mockResolvedValue("MOCK_PEM"),
    };
    lmsProviderManager = {
      getProvider: vi.fn().mockReturnValue({
        signDeepLinkingResponse: vi.fn().mockResolvedValue({ jwt: "signed.dl.jwt" }),
        buildOidcAuthRedirectUrl: vi.fn().mockImplementation(({ state }: { state: string }) => ({
          redirectUrl: `https://canvas.instructure.com/auth?state=${encodeURIComponent(state)}`,
        })),
        verifyLaunchAssertion: vi
          .fn()
          .mockRejectedValue(new Error("Internal JWKS connection refused: 10.0.0.5")),
        verifyCompletionWebhook: vi.fn().mockReturnValue({
          eventId: "evt-1",
          lmsUserSub: "sub-1",
          recipientEmail: "learner@acme.edu",
          recipientName: "Ada",
          scorePct: 95,
        }),
      }),
    };

    service = new LmsConnectorService(
      lmsRepository as never,
      templateRepository as never,
      lmsProviderManager as never,
      encryptionService as never,
      {
        issueCredentialV1: vi.fn().mockRejectedValue(new Error("Prisma internal DB error")),
      } as never,
      { resolvePortalOrigin: vi.fn() } as never,
      undefined,
      undefined,
      undefined,
    );
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });

  it("enforces single-use jti consumption on deep-link session tokens and rejects replay", async () => {
    const token = await service.signDeepLinkSessionToken({
      registrationId: "reg-1",
      organizationId: "org-1",
      workspaceId: "ws-1",
      deploymentId: "dep-1",
      contextId: "course-1",
      contextTitle: "CS101",
      deepLinkReturnUrl: "https://acme.instructure.com/courses/1/deep_links",
      deepLinkData: "opaque",
      resourceLinkId: null,
      agsLineItemUrl: null,
    });

    const verified = await service.verifyDeepLinkSessionToken(token);
    expect(verified.jti).toBeTruthy();

    // First session read + completion succeed
    await expect(service.getDeepLinkSession(token)).resolves.toMatchObject({
      registrationId: "reg-1",
    });
    const completed = await service.completeDeepLink(token, { achievementId: "ach-1" });
    expect(completed.jwt).toBe("signed.dl.jwt");

    // Replaying completeDeepLink OR re-reading getDeepLinkSession must fail with 401
    await expect(
      service.completeDeepLink(token, { achievementId: "ach-1" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(service.getDeepLinkSession(token)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("rejects untrusted deepLinkReturnUrl origins in both getDeepLinkSession and completeDeepLink", async () => {
    const evilToken = await service.signDeepLinkSessionToken({
      registrationId: "reg-1",
      organizationId: "org-1",
      workspaceId: "ws-1",
      deploymentId: "dep-1",
      contextId: "course-1",
      contextTitle: "CS101",
      deepLinkReturnUrl: "https://evil.attacker.example/steal",
      deepLinkData: null,
      resourceLinkId: null,
      agsLineItemUrl: null,
    });

    await expect(service.getDeepLinkSession(evilToken)).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.completeDeepLink(evilToken, { achievementId: "ach-1" }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(lmsRepository.createRule).not.toHaveBeenCalled();
  });

  it("sanitizes unexpected internal error details in handleCompletionWebhook HTTP 200 responses", async () => {
    lmsRepository.findActiveRuleWithRegistrationForWebhook.mockRejectedValueOnce(
      new Error("Prisma connection pool exhausted: postgres://secret"),
    );

    const res = await service.handleCompletionWebhook("rule-1", Buffer.from("{}"), "sig");
    expect(res.httpStatus).toBe(200);
    expect(res.body).toEqual({
      received: true,
      status: "FAILED",
      error: "Webhook processing failed.",
    });
    expect(JSON.stringify(res.body)).not.toContain("postgres://");

    // Issuance error branch must also return sanitized message without leaking internal DB details
    lmsRepository.findActiveRuleWithRegistrationForWebhook.mockResolvedValueOnce({
      id: "rule-1",
      organizationId: "org-1",
      workspaceId: "ws-1",
      registrationId: "reg-1",
      templateId: "tpl-1",
      contextId: "course-1",
      contextTitle: "CS101",
      minimumScorePct: null,
      isTest: false,
      sendRecipientEmail: true,
      encryptedWebhookSecret: "enc:v1:wh",
      registration: baseRegistration,
      template: { id: "tpl-1", name: "CS Cert", defaultAchievementName: "CS101" },
    });

    const issueRes = await service.handleCompletionWebhook("rule-1", Buffer.from("{}"), "sig");
    expect(issueRes.httpStatus).toBe(200);
    expect(issueRes.body).toEqual({
      received: true,
      status: "FAILED",
      error: "Credential issuance failed.",
    });
    expect(JSON.stringify(issueRes.body)).not.toContain("Prisma");
  });

  it("omits internal exception detail from 401 LTI launch error HTML responses", async () => {
    const login = await service.initiateOidcLogin({ login_hint: "user-1" }, "reg-1");
    const state = new URL(login.redirectUrl).searchParams.get("state")!;
    expect(state).toBeTruthy();

    const launchRes = await service.handleLtiLaunch(
      { id_token: "invalid.jwt.token", state },
      "launch",
    );
    expect(launchRes.kind).toBe("html");
    if (launchRes.kind === "html") {
      expect(launchRes.status).toBe(401);
      expect(launchRes.detail).toBeUndefined();
      expect(launchRes.message).not.toContain("10.0.0.5");
    }
  });

  it("returns non-throwing HTTP 403 for handleLtiLaunch and handleCompletionWebhook when lms entitlement is disabled (F034)", async () => {
    const gatedService = new LmsConnectorService(
      lmsRepository as never,
      templateRepository as never,
      lmsProviderManager as never,
      encryptionService as never,
      { issueCredentialV1: vi.fn() } as never,
      { resolvePortalOrigin: vi.fn() } as never,
      undefined,
      undefined,
      undefined,
      {
        getEffectiveEntitlements: vi.fn().mockResolvedValue({ lms: false }),
      } as never,
    );

    try {
      const login = await gatedService.initiateOidcLogin({ login_hint: "user-1" }, "reg-1");
      const state = new URL(login.redirectUrl).searchParams.get("state")!;
      const launchRes = await gatedService.handleLtiLaunch(
        { id_token: "any.jwt.token", state },
        "launch",
      );
      expect(launchRes.kind).toBe("html");
      if (launchRes.kind === "html") {
        expect(launchRes.status).toBe(403);
        expect(launchRes.title).toContain("LMS Integration Unavailable");
      }

      lmsRepository.findActiveRuleWithRegistrationForWebhook.mockResolvedValueOnce({
        id: "rule-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        registrationId: "reg-1",
        templateId: "tpl-1",
        contextId: "course-1",
        contextTitle: "CS101",
        minimumScorePct: null,
        isTest: false,
        sendRecipientEmail: true,
        encryptedWebhookSecret: "enc:v1:wh",
        registration: baseRegistration,
        template: { id: "tpl-1", name: "CS Cert", defaultAchievementName: "CS101" },
      });

      const webhookRes = await gatedService.handleCompletionWebhook(
        "rule-1",
        Buffer.from("{}"),
        "sig",
      );
      expect(webhookRes.httpStatus).toBe(403);
      expect(webhookRes.body).toMatchObject({
        received: false,
        code: "PLAN_ENTITLEMENT_REQUIRED",
        entitlement: "lms",
      });
    } finally {
      await gatedService.onModuleDestroy();
    }
  });
});
