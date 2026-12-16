import {
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { BadRequestException, Injectable, UnauthorizedException } from "@nestjs/common";
import { SignJWT, createLocalJWKSet, importPKCS8, jwtVerify, type JSONWebKeySet } from "jose";
import { SsrfSafeHttpClient } from "../../domains/verifier/ssrf-safe-http.client.js";
import type {
  LmsProvider,
  LmsScoreFetchInput,
  LmsWebhookVerifyInput,
  LtiDeepLinkSignInput,
  LtiOidcLoginInput,
  LtiVerifyLaunchInput,
  VerifiedLmsCompletionPayload,
  VerifiedLmsLaunchClaims,
} from "./lms-provider.interface.js";

const LTI_CLAIM_MESSAGE_TYPE = "https://purl.imsglobal.org/spec/lti/claim/message_type";
const LTI_CLAIM_VERSION = "https://purl.imsglobal.org/spec/lti/claim/version";
const LTI_CLAIM_DEPLOYMENT_ID = "https://purl.imsglobal.org/spec/lti/claim/deployment_id";
const LTI_CLAIM_TARGET_LINK_URI = "https://purl.imsglobal.org/spec/lti/claim/target_link_uri";
const LTI_CLAIM_ROLES = "https://purl.imsglobal.org/spec/lti/claim/roles";
const LTI_CLAIM_CONTEXT = "https://purl.imsglobal.org/spec/lti/claim/context";
const LTI_CLAIM_RESOURCE_LINK = "https://purl.imsglobal.org/spec/lti/claim/resource_link";
const LTI_CLAIM_CUSTOM = "https://purl.imsglobal.org/spec/lti/claim/custom";
const LTI_CLAIM_DL_SETTINGS = "https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings";
const LTI_CLAIM_DL_CONTENT_ITEMS = "https://purl.imsglobal.org/spec/lti-dl/claim/content_items";
const LTI_CLAIM_DL_DATA = "https://purl.imsglobal.org/spec/lti-dl/claim/data";
const LTI_CLAIM_AGS_ENDPOINT = "https://purl.imsglobal.org/spec/lti-ags/claim/endpoint";
const AGS_RESULT_READONLY_SCOPE = "https://purl.imsglobal.org/spec/lti-ags/scope/result.readonly";

const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;
const WEBHOOK_MAX_CLOCK_SKEW_SECONDS = 300;
const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function allowPrivateLmsTargets(): boolean {
  return process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS?.trim() === "true";
}

function validateOutboundUrl(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new BadRequestException(`${label} must be a valid URL.`);
  }
  const allowPrivate = allowPrivateLmsTargets();
  if (parsed.protocol === "https:") {
    return parsed;
  }
  if (allowPrivate && parsed.protocol === "http:") {
    return parsed;
  }
  throw new BadRequestException(`${label} must use https://.`);
}

@Injectable()
export class Lti13Provider implements LmsProvider {
  readonly id = "lti-1.3" as const;

  private readonly jwksCache = new Map<string, { jwks: JSONWebKeySet; expiresAtMs: number }>();

  constructor(private readonly ssrfSafeHttpClient: SsrfSafeHttpClient) {}

  clearJwksCache(): void {
    this.jwksCache.clear();
  }

  async generateRegistrationKeypair(): Promise<{
    kid: string;
    publicKeyJwk: Record<string, unknown>;
    privateKeyPem: string;
  }> {
    const kid = randomUUID();
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
    const publicKeyJwk: Record<string, unknown> = {
      ...jwk,
      kty: "RSA",
      alg: "RS256",
      use: "sig",
      kid,
    };
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    return { kid, publicKeyJwk, privateKeyPem };
  }

  async buildOidcAuthRedirectUrl(input: LtiOidcLoginInput): Promise<{ redirectUrl: string }> {
    const loginHint = input.loginHint?.trim();
    if (!loginHint) {
      throw new BadRequestException("Missing required LTI OIDC login_hint parameter.");
    }

    const authUrl = validateOutboundUrl(input.authLoginUrl, "authLoginUrl");
    authUrl.searchParams.set("scope", "openid");
    authUrl.searchParams.set("response_type", "id_token");
    authUrl.searchParams.set("response_mode", "form_post");
    authUrl.searchParams.set("prompt", "none");
    authUrl.searchParams.set("client_id", input.clientId);
    authUrl.searchParams.set("redirect_uri", input.targetLinkUri);
    authUrl.searchParams.set("login_hint", loginHint);
    authUrl.searchParams.set("state", input.state);
    authUrl.searchParams.set("nonce", input.nonce);
    if (input.ltiMessageHint && input.ltiMessageHint.length > 0) {
      // Forward lti_message_hint verbatim (required by Canvas, Moodle, and Open edX)
      authUrl.searchParams.set("lti_message_hint", input.ltiMessageHint);
    }

    return { redirectUrl: authUrl.toString() };
  }

  private async fetchJwks(jwksUrl: string, forceRefresh = false): Promise<JSONWebKeySet> {
    const now = Date.now();
    if (!forceRefresh) {
      const cached = this.jwksCache.get(jwksUrl);
      if (cached && cached.expiresAtMs > now) {
        return cached.jwks;
      }
    }

    const allowPrivate = allowPrivateLmsTargets();
    const body = await this.ssrfSafeHttpClient.fetchJson(jwksUrl, {
      method: "GET",
      allowHttp: allowPrivate,
      allowPrivateIp: allowPrivate,
      headers: { Accept: "application/json" },
    });

    if (!Array.isArray(body.keys)) {
      throw new UnauthorizedException("LMS platform JWKS endpoint did not return a keys array.");
    }

    const jwks = { keys: body.keys } as JSONWebKeySet;
    this.jwksCache.set(jwksUrl, { jwks, expiresAtMs: now + JWKS_CACHE_TTL_MS });
    return jwks;
  }

  async verifyLaunchAssertion(input: LtiVerifyLaunchInput): Promise<VerifiedLmsLaunchClaims> {
    if (!input.idToken || !input.idToken.trim()) {
      throw new UnauthorizedException("Missing id_token in LTI 1.3 launch.");
    }

    let payload: Record<string, unknown>;
    try {
      const jwks = await this.fetchJwks(input.jwksUrl, false);
      const result = await jwtVerify(input.idToken, createLocalJWKSet(jwks), {
        issuer: input.issuer,
        audience: input.clientId,
        algorithms: ["RS256"],
      });
      payload = result.payload as Record<string, unknown>;
    } catch (firstErr) {
      // Retry once bypassing JWKS cache in case platform rotated its signing key
      try {
        const refreshedJwks = await this.fetchJwks(input.jwksUrl, true);
        const result = await jwtVerify(input.idToken, createLocalJWKSet(refreshedJwks), {
          issuer: input.issuer,
          audience: input.clientId,
          algorithms: ["RS256"],
        });
        payload = result.payload as Record<string, unknown>;
      } catch {
        throw new UnauthorizedException(
          `LTI 1.3 id_token verification failed: ${firstErr instanceof Error ? firstErr.message : String(firstErr)}`,
        );
      }
    }

    // OIDC Core §3.1.3.7: azp MUST equal client_id whenever aud is an array with >1 element
    if (Array.isArray(payload.aud) && payload.aud.length > 1) {
      if (payload.azp !== input.clientId) {
        throw new UnauthorizedException("LTI id_token azp claim does not match client_id.");
      }
    }

    const nonce = asNonEmptyString(payload.nonce);
    if (!nonce || nonce !== input.expectedNonce) {
      throw new UnauthorizedException("LTI id_token nonce mismatch.");
    }

    const targetLinkUri = asNonEmptyString(payload[LTI_CLAIM_TARGET_LINK_URI]);
    if (!targetLinkUri || targetLinkUri !== input.expectedTargetLinkUri) {
      throw new UnauthorizedException("LTI id_token target_link_uri mismatch.");
    }

    const version = asNonEmptyString(payload[LTI_CLAIM_VERSION]);
    if (version !== "1.3.0") {
      throw new UnauthorizedException(`Unsupported LTI version "${version ?? ""}".`);
    }

    const messageType = asNonEmptyString(payload[LTI_CLAIM_MESSAGE_TYPE]);
    if (messageType !== "LtiResourceLinkRequest" && messageType !== "LtiDeepLinkingRequest") {
      throw new UnauthorizedException(`Unsupported LTI message_type "${messageType ?? ""}".`);
    }

    const deploymentId = asNonEmptyString(payload[LTI_CLAIM_DEPLOYMENT_ID]);
    if (!deploymentId) {
      throw new UnauthorizedException("Missing LTI deployment_id claim.");
    }

    const sub = asNonEmptyString(payload.sub);
    if (!sub) {
      throw new UnauthorizedException("Missing LTI sub claim.");
    }

    const rolesRaw = payload[LTI_CLAIM_ROLES];
    const roles = Array.isArray(rolesRaw)
      ? rolesRaw.filter((r): r is string => typeof r === "string")
      : [];

    const contextObj = asRecord(payload[LTI_CLAIM_CONTEXT]);
    const contextId = asNonEmptyString(contextObj?.id);
    const context = contextId
      ? {
          id: contextId,
          title: asNonEmptyString(contextObj?.title),
          label: asNonEmptyString(contextObj?.label),
        }
      : null;

    const rlObj = asRecord(payload[LTI_CLAIM_RESOURCE_LINK]);
    const rlId = asNonEmptyString(rlObj?.id);
    const resourceLink = rlId
      ? {
          id: rlId,
          title: asNonEmptyString(rlObj?.title),
        }
      : null;

    const customObj = asRecord(payload[LTI_CLAIM_CUSTOM]);
    const custom: Record<string, string> = {};
    if (customObj) {
      for (const [k, v] of Object.entries(customObj)) {
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
          custom[k] = String(v);
        }
      }
    }

    const dlObj = asRecord(payload[LTI_CLAIM_DL_SETTINGS]);
    const dlReturnUrl = asNonEmptyString(dlObj?.deep_link_return_url);
    const deepLinkingSettings = dlReturnUrl
      ? {
          deepLinkReturnUrl: dlReturnUrl,
          data: typeof dlObj?.data === "string" ? dlObj.data : null,
          acceptTypes: Array.isArray(dlObj?.accept_types)
            ? dlObj.accept_types.filter((t): t is string => typeof t === "string")
            : [],
          acceptPresentationDocumentTargets: Array.isArray(
            dlObj?.accept_presentation_document_targets,
          )
            ? dlObj.accept_presentation_document_targets.filter(
                (t): t is string => typeof t === "string",
              )
            : [],
        }
      : null;

    const agsObj = asRecord(payload[LTI_CLAIM_AGS_ENDPOINT]);
    const agsEndpoint = agsObj
      ? {
          lineitem: asNonEmptyString(agsObj.lineitem),
          lineitems: asNonEmptyString(agsObj.lineitems),
          scope: Array.isArray(agsObj.scope)
            ? agsObj.scope.filter((s): s is string => typeof s === "string")
            : [],
        }
      : null;

    const email = asNonEmptyString(payload.email);
    const givenName = asNonEmptyString(payload.given_name);
    const familyName = asNonEmptyString(payload.family_name);
    const combinedName = [givenName, familyName].filter(Boolean).join(" ").trim();
    const name =
      asNonEmptyString(payload.name) ||
      (combinedName.length > 0 ? combinedName : null) ||
      (email ? email.split("@")[0] || email : sub);

    return {
      messageType,
      version: "1.3.0",
      deploymentId,
      sub,
      jti: asNonEmptyString(payload.jti),
      nonce,
      name,
      email,
      roles,
      context,
      resourceLink,
      custom,
      deepLinkingSettings,
      agsEndpoint,
    };
  }

  async signDeepLinkingResponse(input: LtiDeepLinkSignInput): Promise<{ jwt: string }> {
    validateOutboundUrl(input.deepLinkReturnUrl, "deepLinkReturnUrl");
    const privateKey = await importPKCS8(input.toolPrivateKeyPem, "RS256");

    const now = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = {
      nonce: randomBytes(16).toString("hex"),
      [LTI_CLAIM_MESSAGE_TYPE]: "LtiDeepLinkingResponse",
      [LTI_CLAIM_VERSION]: "1.3.0",
      [LTI_CLAIM_DEPLOYMENT_ID]: input.deploymentId,
      [LTI_CLAIM_DL_CONTENT_ITEMS]: input.contentItems,
    };
    if (input.data !== undefined && input.data !== null) {
      claims[LTI_CLAIM_DL_DATA] = input.data;
    }

    const jwt = await new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", typ: "JWT", kid: input.toolKeyKid })
      .setIssuer(input.clientId)
      .setAudience(input.issuer)
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(privateKey);

    return { jwt };
  }

  async fetchLearnerScorePct(input: LmsScoreFetchInput): Promise<number | null> {
    const lineItemParsed = validateOutboundUrl(input.lineItemUrl, "agsLineItemUrl");

    // Origin allowlist prevents SSRF while supporting Canvas Cloud split-origin deployments (F016 §4.1)
    const allowedOrigins = new Set<string>();
    for (const candidate of [
      input.issuer,
      input.authLoginUrl,
      input.authTokenUrl,
      input.jwksUrl,
      input.platformInstanceOrigin,
      input.configuredLineItemUrl,
    ]) {
      if (!candidate || !candidate.trim()) continue;
      try {
        allowedOrigins.add(new URL(candidate.trim()).origin.toLowerCase());
      } catch {
        // Ignore malformed optional origin values
      }
    }

    if (!allowedOrigins.has(lineItemParsed.origin.toLowerCase())) {
      throw new BadRequestException(
        `AGS lineitem origin "${lineItemParsed.origin}" is not in the registration's trusted origin allowlist.`,
      );
    }

    const allowPrivate = allowPrivateLmsTargets();
    const privateKey = await importPKCS8(input.toolPrivateKeyPem, "RS256");
    const now = Math.floor(Date.now() / 1000);

    const clientAssertion = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", typ: "JWT", kid: input.toolKeyKid })
      .setIssuer(input.clientId)
      .setSubject(input.clientId)
      .setAudience(input.authTokenUrl)
      .setJti(randomUUID())
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(privateKey);

    const formBody = new URLSearchParams({
      grant_type: "client_credentials",
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: clientAssertion,
      scope: AGS_RESULT_READONLY_SCOPE,
    }).toString();

    const tokenResponse = await this.ssrfSafeHttpClient.fetchJson(input.authTokenUrl, {
      method: "POST",
      allowHttp: allowPrivate,
      allowPrivateIp: allowPrivate,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: formBody,
    });

    const accessToken = asNonEmptyString(tokenResponse.access_token);
    if (!accessToken) {
      throw new Error("LMS OAuth2 token endpoint did not return an access_token.");
    }

    // Preserve Moodle query parameters (?type_id=...) cleanly when appending /results
    const resultsUrl = new URL(lineItemParsed.toString());
    resultsUrl.pathname = `${resultsUrl.pathname.replace(/\/+$/, "")}/results`;
    resultsUrl.searchParams.set("user_id", input.lmsUserSub);

    // AGS 2.0 §3.3 returns a JSON Result[] array, so use requestText (not fetchJson)
    const agsRes = await this.ssrfSafeHttpClient.requestText(resultsUrl.toString(), {
      method: "GET",
      allowHttp: allowPrivate,
      allowPrivateIp: allowPrivate,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.ims.lis.v2.resultcontainer+json, application/json",
      },
    });

    if (agsRes.status < 200 || agsRes.status >= 300) {
      throw new Error(`LMS AGS results endpoint returned HTTP ${agsRes.status}.`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(agsRes.body);
    } catch {
      throw new Error("LMS AGS results response is not valid JSON.");
    }

    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }

    const matching = parsed.find(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { userId?: unknown }).userId === input.lmsUserSub,
    );

    const record = asRecord(matching);
    if (
      !record ||
      typeof record.resultScore !== "number" ||
      !Number.isFinite(record.resultScore) ||
      record.resultScore < 0
    ) {
      return null;
    }

    const maximum =
      record.resultMaximum === undefined || record.resultMaximum === null
        ? 1
        : Number(record.resultMaximum);
    if (!Number.isFinite(maximum) || maximum <= 0) {
      return null;
    }

    return (record.resultScore / maximum) * 100;
  }

  verifyCompletionWebhook(input: LmsWebhookVerifyInput): VerifiedLmsCompletionPayload {
    const sigHeader = input.signatureHeader?.trim();
    if (!sigHeader) {
      throw new BadRequestException("Missing X-Credify-Lms-Signature header.");
    }

    const parts = new Map<string, string>();
    for (const token of sigHeader.split(",")) {
      const eq = token.indexOf("=");
      if (eq === -1) continue;
      parts.set(token.slice(0, eq).trim(), token.slice(eq + 1).trim());
    }

    const rawTimestamp = parts.get("t");
    const rawV1 = parts.get("v1");
    if (!rawTimestamp || !rawV1 || !/^\d+$/.test(rawTimestamp)) {
      throw new BadRequestException("Malformed X-Credify-Lms-Signature header.");
    }

    const timestampSec = Number(rawTimestamp);
    const nowSec = input.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (
      !Number.isFinite(timestampSec) ||
      Math.abs(nowSec - timestampSec) > WEBHOOK_MAX_CLOCK_SKEW_SECONDS
    ) {
      throw new BadRequestException(
        "LMS webhook signature timestamp is outside the 5-minute window.",
      );
    }

    const rawText = Buffer.isBuffer(input.rawBody)
      ? input.rawBody.toString("utf8")
      : String(input.rawBody);

    const expectedHex = createHmac("sha256", input.webhookSecret)
      .update(`${timestampSec}.${rawText}`, "utf8")
      .digest("hex");

    const actualBuf = Buffer.from(rawV1, "utf8");
    const expectedBuf = Buffer.from(expectedHex, "utf8");
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      throw new BadRequestException("Invalid LMS webhook HMAC signature.");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new BadRequestException("LMS webhook body must be valid JSON.");
    }

    const body = asRecord(parsed);
    if (!body) {
      throw new BadRequestException("LMS webhook body must be a JSON object.");
    }

    const lmsUserSub =
      asNonEmptyString(body.lmsUserSub) ||
      asNonEmptyString(body.userId) ||
      asNonEmptyString(body.sub);
    if (!lmsUserSub) {
      throw new BadRequestException("LMS webhook payload is missing lmsUserSub.");
    }

    const recipientEmail = (
      asNonEmptyString(body.recipientEmail) ||
      asNonEmptyString(body.email) ||
      ""
    ).toLowerCase();
    if (
      !recipientEmail ||
      recipientEmail.length > 320 ||
      !SIMPLE_EMAIL_REGEX.test(recipientEmail)
    ) {
      throw new BadRequestException("LMS webhook payload is missing a valid recipientEmail.");
    }

    const recipientName =
      asNonEmptyString(body.recipientName) ||
      asNonEmptyString(body.name) ||
      recipientEmail.split("@")[0] ||
      "Learner";

    const eventId = asNonEmptyString(body.eventId) || `webhook:${lmsUserSub}:${timestampSec}`;
    const contextId = asNonEmptyString(body.contextId) ?? undefined;

    let scorePct: number | null | undefined = undefined;
    if (body.scorePct !== undefined && body.scorePct !== null) {
      const numeric = Number(body.scorePct);
      if (!Number.isFinite(numeric) || numeric < 0 || numeric > 100) {
        throw new BadRequestException("scorePct must be a number between 0 and 100.");
      }
      scorePct = numeric;
    }

    return {
      eventId,
      lmsUserSub,
      recipientEmail,
      recipientName,
      contextId,
      scorePct,
    };
  }
}
