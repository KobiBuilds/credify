import { createHmac, generateKeyPairSync } from "node:crypto";
import { SignJWT, createLocalJWKSet, jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Lti13Provider } from "./lti13.provider.js";
import type { SsrfSafeHttpClient } from "../../domains/verifier/ssrf-safe-http.client.js";

describe("F016 Lti13Provider unit suite", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "false";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("AC-2: builds OIDC login redirect forwarding lti_message_hint verbatim and requires login_hint", async () => {
    const provider = new Lti13Provider({} as SsrfSafeHttpClient);

    await expect(
      provider.buildOidcAuthRedirectUrl({
        authLoginUrl: "https://sso.canvaslms.com/api/lti/authorize_redirect",
        clientId: "client-123",
        targetLinkUri: "https://api.credify.test/api/lti/launch",
        loginHint: "   ",
        state: "state-1",
        nonce: "nonce-1",
      }),
    ).rejects.toThrow(/login_hint/i);

    const { redirectUrl } = await provider.buildOidcAuthRedirectUrl({
      authLoginUrl: "https://sso.canvaslms.com/api/lti/authorize_redirect",
      clientId: "client-123",
      targetLinkUri: "https://api.credify.test/api/lti/launch",
      loginHint: "user-hint-42",
      ltiMessageHint: "opaque-msg-hint-xyz",
      state: "state-1",
      nonce: "nonce-1",
    });

    const parsed = new URL(redirectUrl);
    expect(parsed.searchParams.get("scope")).toBe("openid");
    expect(parsed.searchParams.get("response_type")).toBe("id_token");
    expect(parsed.searchParams.get("response_mode")).toBe("form_post");
    expect(parsed.searchParams.get("prompt")).toBe("none");
    expect(parsed.searchParams.get("login_hint")).toBe("user-hint-42");
    expect(parsed.searchParams.get("lti_message_hint")).toBe("opaque-msg-hint-xyz");
    expect(parsed.searchParams.get("state")).toBe("state-1");
    expect(parsed.searchParams.get("nonce")).toBe("nonce-1");
  });

  it("AC-2 & AC-3: verifies RS256 launch JWT with multi-aud azp check and signs Deep Linking 2.0 response echoing data", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const platformJwk = {
      ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
      kty: "RSA",
      alg: "RS256",
      use: "sig",
      kid: "platform-key-1",
    };

    const ssrfMock = {
      fetchJson: vi.fn().mockResolvedValue({ keys: [platformJwk] }),
      requestText: vi.fn(),
    } as unknown as SsrfSafeHttpClient;

    const provider = new Lti13Provider(ssrfMock);

    // Multi-audience token WITHOUT matching azp -> rejected
    const badAzpToken = await new SignJWT({
      nonce: "nonce-ok",
      azp: "other-client",
      "https://purl.imsglobal.org/spec/lti/claim/message_type": "LtiDeepLinkingRequest",
      "https://purl.imsglobal.org/spec/lti/claim/version": "1.3.0",
      "https://purl.imsglobal.org/spec/lti/claim/deployment_id": "dep-1",
      "https://purl.imsglobal.org/spec/lti/claim/target_link_uri":
        "https://api.credify.test/api/lti/launch",
    })
      .setProtectedHeader({ alg: "RS256", kid: "platform-key-1" })
      .setIssuer("https://canvas.instructure.com")
      .setAudience(["client-123", "extra-aud"])
      .setSubject("inst-1")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

    await expect(
      provider.verifyLaunchAssertion({
        idToken: badAzpToken,
        issuer: "https://canvas.instructure.com",
        clientId: "client-123",
        jwksUrl: "https://sso.canvaslms.com/api/lti/security/jwks",
        expectedNonce: "nonce-ok",
        expectedTargetLinkUri: "https://api.credify.test/api/lti/launch",
      }),
    ).rejects.toThrow(/azp/i);

    // Valid Deep Linking token with matching azp
    const validDlToken = await new SignJWT({
      nonce: "nonce-ok",
      azp: "client-123",
      email: "prof@acme.edu",
      name: "Prof Ada",
      "https://purl.imsglobal.org/spec/lti/claim/message_type": "LtiDeepLinkingRequest",
      "https://purl.imsglobal.org/spec/lti/claim/version": "1.3.0",
      "https://purl.imsglobal.org/spec/lti/claim/deployment_id": "dep-1",
      "https://purl.imsglobal.org/spec/lti/claim/target_link_uri":
        "https://api.credify.test/api/lti/launch",
      "https://purl.imsglobal.org/spec/lti/claim/roles": [
        "http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor",
      ],
      "https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings": {
        deep_link_return_url: "https://stanford.instructure.com/deep_links/return",
        data: "opaque-csrf-data-99",
      },
    })
      .setProtectedHeader({ alg: "RS256", kid: "platform-key-1" })
      .setIssuer("https://canvas.instructure.com")
      .setAudience(["client-123", "extra-aud"])
      .setSubject("inst-1")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

    const claims = await provider.verifyLaunchAssertion({
      idToken: validDlToken,
      issuer: "https://canvas.instructure.com",
      clientId: "client-123",
      jwksUrl: "https://sso.canvaslms.com/api/lti/security/jwks",
      expectedNonce: "nonce-ok",
      expectedTargetLinkUri: "https://api.credify.test/api/lti/launch",
    });

    expect(claims.messageType).toBe("LtiDeepLinkingRequest");
    expect(claims.deepLinkingSettings?.data).toBe("opaque-csrf-data-99");

    // Sign Deep Linking Response and verify swapped iss/aud + echoed data
    const toolKeys = await provider.generateRegistrationKeypair();
    const { jwt } = await provider.signDeepLinkingResponse({
      clientId: "client-123",
      issuer: "https://canvas.instructure.com",
      deploymentId: "dep-1",
      toolKeyKid: toolKeys.kid,
      toolPrivateKeyPem: toolKeys.privateKeyPem,
      deepLinkReturnUrl: "https://stanford.instructure.com/deep_links/return",
      data: "opaque-csrf-data-99",
      contentItems: [
        {
          type: "ltiResourceLink",
          title: "Claim Badge",
          url: "https://api.credify.test/api/lti/launch",
          custom: { credify_rule_id: "rule-1" },
        },
      ],
    });

    const verified = await jwtVerify(jwt, createLocalJWKSet({ keys: [toolKeys.publicKeyJwk] }), {
      issuer: "client-123",
      audience: "https://canvas.instructure.com",
      algorithms: ["RS256"],
    });
    expect(verified.protectedHeader.kid).toBe(toolKeys.kid);
    expect(verified.payload["https://purl.imsglobal.org/spec/lti-dl/claim/data"]).toBe(
      "opaque-csrf-data-99",
    );
  });

  it("AC-4: parses AGS 2.0 Result[] JSON arrays via requestText, preserves Moodle query params, honors platformInstanceOrigin, and blocks SSRF origins", async () => {
    const requestText = vi.fn().mockResolvedValue({
      status: 200,
      headers: {},
      body: JSON.stringify([{ userId: "u-1", resultScore: 8.5, resultMaximum: 10 }]),
    });
    const fetchJson = vi.fn().mockResolvedValue({ access_token: "ags-token-1" });
    const provider = new Lti13Provider({
      fetchJson,
      requestText,
    } as unknown as SsrfSafeHttpClient);

    const toolKeys = await provider.generateRegistrationKeypair();

    // Canvas Cloud split origin + Moodle ?type_id=1 query preservation
    const score = await provider.fetchLearnerScorePct({
      issuer: "https://canvas.instructure.com",
      authLoginUrl: "https://sso.canvaslms.com/api/lti/authorize_redirect",
      authTokenUrl: "https://sso.canvaslms.com/login/oauth2/token",
      jwksUrl: "https://sso.canvaslms.com/api/lti/security/jwks",
      platformInstanceOrigin: "https://stanford.instructure.com",
      lineItemUrl: "https://stanford.instructure.com/api/lti/courses/1/line_items/7?type_id=1",
      clientId: "client-123",
      toolKeyKid: toolKeys.kid,
      toolPrivateKeyPem: toolKeys.privateKeyPem,
      lmsUserSub: "u-1",
    });

    expect(score).toBeCloseTo(85);
    expect(requestText).toHaveBeenCalledWith(
      "https://stanford.instructure.com/api/lti/courses/1/line_items/7/results?type_id=1&user_id=u-1",
      expect.anything(),
    );

    // resultMaximum <= 0 returns null safely
    requestText.mockResolvedValueOnce({
      status: 200,
      headers: {},
      body: JSON.stringify([{ userId: "u-1", resultScore: 1, resultMaximum: 0 }]),
    });
    expect(
      await provider.fetchLearnerScorePct({
        issuer: "https://canvas.instructure.com",
        authLoginUrl: "https://sso.canvaslms.com/api/lti/authorize_redirect",
        authTokenUrl: "https://sso.canvaslms.com/login/oauth2/token",
        jwksUrl: "https://sso.canvaslms.com/api/lti/security/jwks",
        platformInstanceOrigin: "https://stanford.instructure.com",
        lineItemUrl: "https://stanford.instructure.com/api/lti/courses/1/line_items/7",
        clientId: "client-123",
        toolKeyKid: toolKeys.kid,
        toolPrivateKeyPem: toolKeys.privateKeyPem,
        lmsUserSub: "u-1",
      }),
    ).toBeNull();

    // SEC-M5: Mismatched userId MUST return null (never fall back to parsed[0])
    requestText.mockResolvedValueOnce({
      status: 200,
      headers: {},
      body: JSON.stringify([{ userId: "other-learner-99", resultScore: 10, resultMaximum: 10 }]),
    });
    expect(
      await provider.fetchLearnerScorePct({
        issuer: "https://canvas.instructure.com",
        authLoginUrl: "https://sso.canvaslms.com/api/lti/authorize_redirect",
        authTokenUrl: "https://sso.canvaslms.com/login/oauth2/token",
        jwksUrl: "https://sso.canvaslms.com/api/lti/security/jwks",
        platformInstanceOrigin: "https://stanford.instructure.com",
        lineItemUrl: "https://stanford.instructure.com/api/lti/courses/1/line_items/7",
        clientId: "client-123",
        toolKeyKid: toolKeys.kid,
        toolPrivateKeyPem: toolKeys.privateKeyPem,
        lmsUserSub: "u-1",
      }),
    ).toBeNull();

    // SEC-M5: Negative resultScore returns null safely
    requestText.mockResolvedValueOnce({
      status: 200,
      headers: {},
      body: JSON.stringify([{ userId: "u-1", resultScore: -5, resultMaximum: 10 }]),
    });
    expect(
      await provider.fetchLearnerScorePct({
        issuer: "https://canvas.instructure.com",
        authLoginUrl: "https://sso.canvaslms.com/api/lti/authorize_redirect",
        authTokenUrl: "https://sso.canvaslms.com/login/oauth2/token",
        jwksUrl: "https://sso.canvaslms.com/api/lti/security/jwks",
        platformInstanceOrigin: "https://stanford.instructure.com",
        lineItemUrl: "https://stanford.instructure.com/api/lti/courses/1/line_items/7",
        clientId: "client-123",
        toolKeyKid: toolKeys.kid,
        toolPrivateKeyPem: toolKeys.privateKeyPem,
        lmsUserSub: "u-1",
      }),
    ).toBeNull();

    // Untrusted SSRF origin blocked before any network call
    await expect(
      provider.fetchLearnerScorePct({
        issuer: "https://canvas.instructure.com",
        authLoginUrl: "https://sso.canvaslms.com/api/lti/authorize_redirect",
        authTokenUrl: "https://sso.canvaslms.com/login/oauth2/token",
        jwksUrl: "https://sso.canvaslms.com/api/lti/security/jwks",
        lineItemUrl: "https://evil-attacker.example.com/line_items/1",
        clientId: "client-123",
        toolKeyKid: toolKeys.kid,
        toolPrivateKeyPem: toolKeys.privateKeyPem,
        lmsUserSub: "u-1",
      }),
    ).rejects.toThrow(/trusted origin allowlist/i);
  });

  it("AC-5: verifies timestamp-bound ${t}.${rawBody} webhook HMAC and rejects tampered t or stale timestamps", () => {
    const provider = new Lti13Provider({} as SsrfSafeHttpClient);
    const secret = "test_lms_rule_hmac_secret_abcdef0123456789";
    const nowSec = 1_760_000_000;
    const rawBody = JSON.stringify({
      eventId: "evt-1",
      lmsUserSub: "learner-99",
      recipientName: "Ada Lovelace",
      recipientEmail: "ada@acme.edu",
      contextId: "cs-101",
      scorePct: 95,
    });
    const sigHex = createHmac("sha256", secret)
      .update(`${nowSec}.${rawBody}`, "utf8")
      .digest("hex");

    const verified = provider.verifyCompletionWebhook({
      rawBody: Buffer.from(rawBody, "utf8"),
      signatureHeader: `t=${nowSec},v1=${sigHex}`,
      webhookSecret: secret,
      nowSeconds: nowSec + 10,
    });
    expect(verified.lmsUserSub).toBe("learner-99");
    expect(verified.scorePct).toBe(95);

    // Tampered t with original signature -> rejected
    expect(() =>
      provider.verifyCompletionWebhook({
        rawBody: Buffer.from(rawBody, "utf8"),
        signatureHeader: `t=${nowSec + 1},v1=${sigHex}`,
        webhookSecret: secret,
        nowSeconds: nowSec + 10,
      }),
    ).toThrow(/Invalid LMS webhook HMAC signature/i);

    // Stale timestamp (> 5 min) -> rejected
    expect(() =>
      provider.verifyCompletionWebhook({
        rawBody: Buffer.from(rawBody, "utf8"),
        signatureHeader: `t=${nowSec - 600},v1=${sigHex}`,
        webhookSecret: secret,
        nowSeconds: nowSec,
      }),
    ).toThrow(/5-minute window/i);

    // Oversized / adversarial repeated-dot email -> rejected in linear time
    const evilBody = JSON.stringify({
      eventId: "evt-redos",
      lmsUserSub: "learner-99",
      recipientEmail: `a@${"a.".repeat(200)}`,
    });
    const evilSig = createHmac("sha256", secret)
      .update(`${nowSec}.${evilBody}`, "utf8")
      .digest("hex");
    const startMs = performance.now();
    expect(() =>
      provider.verifyCompletionWebhook({
        rawBody: Buffer.from(evilBody, "utf8"),
        signatureHeader: `t=${nowSec},v1=${evilSig}`,
        webhookSecret: secret,
        nowSeconds: nowSec,
      }),
    ).toThrow(/valid recipientEmail/i);
    expect(performance.now() - startMs).toBeLessThan(100);
  });
});
