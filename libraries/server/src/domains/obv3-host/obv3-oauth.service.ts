import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { HttpStatus, Injectable } from "@nestjs/common";
import {
  ALL_OBV3_OAUTH_SCOPES,
  OBV3_OAUTH_SCOPES,
  generatePrefixedId,
  type Obv3AuthorizeContextDto,
  type Obv3ConnectedAppGrantDto,
  type Obv3OAuthScope,
} from "@credify/helpers";
import { PrismaService } from "../../database/prisma.service.js";
import { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import {
  Obv3OAuthRepository,
  type Obv3OAuthClientAuthRecord,
} from "../../database/repositories/obv3-oauth.repository.js";
import type {
  Obv3AuthorizeDecisionDto,
  Obv3OAuthRevokeRequestDto,
  Obv3OAuthTokenRequestDto,
  RegisterObv3OAuthClientDto,
} from "../../dtos/obv3-host/obv3-host.dto.js";
import { isPrivateOrReservedIp } from "../verifier/ssrf-safe-http.client.js";
import { Obv3ApiException } from "./obv3-api.exception.js";
import { Obv3OAuthProtocolException } from "./obv3-oauth.exception.js";

export const OBV3_CLIENT_ID_PREFIX = "cred_obv3_cli_";
export const OBV3_CLIENT_SECRET_PREFIX = "cred_obv3_sec_";
export const OBV3_AUTH_CODE_PREFIX = "cred_obv3_code_";
export const OBV3_ACCESS_TOKEN_PREFIX = "cred_obv3_at_";
export const OBV3_REFRESH_TOKEN_PREFIX = "cred_obv3_rt_";

const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const ACCESS_TOKEN_TTL_SECONDS = 3600; // 1 hour
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const ALLOWED_SCOPE_SET = new Set<string>(ALL_OBV3_OAUTH_SCOPES);
const ALLOWED_GRANT_TYPES = new Set(["authorization_code", "refresh_token"]);
const PKCE_VERIFIER_REGEX = /^[A-Za-z0-9._~-]{43,128}$/;
const PKCE_CHALLENGE_REGEX = /^[A-Za-z0-9_-]{43,128}$/;

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function constantTimeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "utf8");
  const b = Buffer.from(bHex, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function getCanonicalFrontendOrigin(): string {
  return (
    process.env.FRONTEND_URL?.trim() ||
    process.env.MAIN_URL?.trim() ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");
}

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return clean === "localhost" || clean === "127.0.0.1" || clean === "::1";
}

function isHttpLoopbackAllowed(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
}

function validateClientUrl(
  raw: string,
  field: string,
  errorCode: "invalid_client_metadata" | "invalid_redirect_uri",
): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Obv3OAuthProtocolException(errorCode, `${field} must be a valid URL.`);
  }

  if (parsed.username || parsed.password) {
    throw new Obv3OAuthProtocolException(errorCode, `${field} must not contain credentials.`);
  }
  if (parsed.hash) {
    throw new Obv3OAuthProtocolException(errorCode, `${field} must not contain a URI fragment.`);
  }

  const cleanHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const allowLoopback = isHttpLoopbackAllowed() && isLoopbackHost(cleanHost);

  if (parsed.protocol === "https:") {
    // Allow HTTPS everywhere except literal private/reserved IPs or local/internal hostnames (unless local dev loopback)
    if (!allowLoopback) {
      if (isIP(cleanHost) !== 0 && isPrivateOrReservedIp(cleanHost)) {
        throw new Obv3OAuthProtocolException(
          errorCode,
          `${field} must not target a private or reserved IP address.`,
        );
      }
      if (
        cleanHost === "localhost" ||
        cleanHost.endsWith(".localhost") ||
        cleanHost.endsWith(".local") ||
        cleanHost.endsWith(".internal")
      ) {
        throw new Obv3OAuthProtocolException(
          errorCode,
          `${field} must not target a local or internal hostname.`,
        );
      }
    }
    return parsed;
  }

  if (parsed.protocol === "http:" && allowLoopback) {
    return parsed;
  }

  throw new Obv3OAuthProtocolException(errorCode, `${field} must use the https:// scheme.`);
}

function parseScopes(rawScope?: string): Obv3OAuthScope[] {
  if (!rawScope || !rawScope.trim()) {
    return [];
  }
  const tokens = rawScope
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0);
  const unique: Obv3OAuthScope[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (!ALLOWED_SCOPE_SET.has(token)) {
      throw new Obv3OAuthProtocolException(
        "invalid_scope",
        `Unsupported OB 3.0 OAuth scope "${token}".`,
      );
    }
    if (!seen.has(token)) {
      seen.add(token);
      unique.push(token as Obv3OAuthScope);
    }
  }
  return unique;
}

function decodeFormUrlComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, "%20"));
  } catch {
    return value;
  }
}

function parseBasicAuthHeader(header?: string): { clientId: string; clientSecret: string } | null {
  if (!header) {
    return null;
  }
  const match = header.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!match) {
    return null;
  }
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const colonIdx = decoded.indexOf(":");
  if (colonIdx <= 0) {
    return null;
  }
  const rawUser = decoded.slice(0, colonIdx);
  const rawPass = decoded.slice(colonIdx + 1);
  return {
    clientId: decodeFormUrlComponent(rawUser),
    clientSecret: decodeFormUrlComponent(rawPass),
  };
}

function appendRedirectParams(baseRedirectUri: string, params: Record<string, string>): string {
  const url = new URL(baseRedirectUri);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  return url.toString();
}

export interface AuthenticatedObv3TokenContext {
  tokenId: string;
  familyId: string;
  clientId: string;
  scopes: Obv3OAuthScope[];
  learnerProfile: {
    id: string;
    email: string;
    username: string | null;
    displayName: string;
    headline: string | null;
    bio: string | null;
    avatarUrl: string | null;
    linkedinUrl: string | null;
    websiteUrl: string | null;
    learnerDid: string | null;
    isPublic: boolean;
  };
}

@Injectable()
export class Obv3OAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly obv3OAuthRepository: Obv3OAuthRepository,
    private readonly learnerProfileRepository: LearnerProfileRepository,
  ) {}

  /**
   * Open RFC 7591 Dynamic Client Registration (OB-30 §7.1.1.2 — no Initial Access Token).
   */
  async registerClient(
    dto: RegisterObv3OAuthClientDto,
    clientIp?: string,
  ): Promise<Record<string, unknown>> {
    const clientName = dto.client_name.trim();
    if (!clientName) {
      throw new Obv3OAuthProtocolException(
        "invalid_client_metadata",
        "client_name must not be empty.",
      );
    }

    const parsedClientUri = validateClientUrl(
      dto.client_uri,
      "client_uri",
      "invalid_client_metadata",
    );
    const expectedHost = parsedClientUri.hostname.toLowerCase();

    if (!Array.isArray(dto.redirect_uris) || dto.redirect_uris.length === 0) {
      throw new Obv3OAuthProtocolException(
        "invalid_redirect_uri",
        "At least one redirect_uri is required.",
      );
    }
    if (dto.redirect_uris.length > 5) {
      throw new Obv3OAuthProtocolException(
        "invalid_redirect_uri",
        "At most 5 redirect_uris may be registered per client.",
      );
    }

    const redirectUris: string[] = [];
    const seenRedirect = new Set<string>();
    for (const rawRedirect of dto.redirect_uris) {
      const parsedRedirect = validateClientUrl(
        rawRedirect,
        "redirect_uris",
        "invalid_redirect_uri",
      );
      if (parsedRedirect.hostname.toLowerCase() !== expectedHost) {
        throw new Obv3OAuthProtocolException(
          "invalid_redirect_uri",
          `redirect_uri hostname "${parsedRedirect.hostname}" must match client_uri hostname "${expectedHost}".`,
        );
      }
      const normalized = parsedRedirect.toString();
      if (!seenRedirect.has(normalized)) {
        seenRedirect.add(normalized);
        redirectUris.push(normalized);
      }
    }

    const validateOptionalSameHost = (raw: string | undefined, field: string): string | null => {
      if (!raw || !raw.trim()) {
        return null;
      }
      const parsed = validateClientUrl(raw, field, "invalid_client_metadata");
      if (parsed.hostname.toLowerCase() !== expectedHost) {
        throw new Obv3OAuthProtocolException(
          "invalid_client_metadata",
          `${field} hostname "${parsed.hostname}" must match client_uri hostname "${expectedHost}".`,
        );
      }
      return parsed.toString();
    };

    const logoUri = validateOptionalSameHost(dto.logo_uri, "logo_uri");
    const tosUri = validateOptionalSameHost(dto.tos_uri, "tos_uri");
    const policyUri = validateOptionalSameHost(dto.policy_uri, "policy_uri");

    const grantTypes =
      dto.grant_types && dto.grant_types.length > 0
        ? Array.from(new Set(dto.grant_types))
        : ["authorization_code", "refresh_token"];
    for (const gt of grantTypes) {
      if (!ALLOWED_GRANT_TYPES.has(gt)) {
        throw new Obv3OAuthProtocolException(
          "invalid_client_metadata",
          `Unsupported grant_type "${gt}".`,
        );
      }
    }
    if (!grantTypes.includes("authorization_code")) {
      throw new Obv3OAuthProtocolException(
        "invalid_client_metadata",
        'grant_types must include "authorization_code".',
      );
    }

    const responseTypes =
      dto.response_types && dto.response_types.length > 0
        ? Array.from(new Set(dto.response_types))
        : ["code"];
    if (responseTypes.some((rt) => rt !== "code")) {
      throw new Obv3OAuthProtocolException(
        "invalid_client_metadata",
        'Only response_type "code" is supported.',
      );
    }

    const tokenEndpointAuthMethod = dto.token_endpoint_auth_method ?? "client_secret_basic";

    let normalizedScope: string | null = null;
    if (dto.scope !== undefined && dto.scope.trim().length > 0) {
      try {
        const parsedScopes = parseScopes(dto.scope);
        normalizedScope = parsedScopes.join(" ");
      } catch (err) {
        throw new Obv3OAuthProtocolException(
          "invalid_client_metadata",
          err instanceof Error ? err.message : "Invalid scope in client registration.",
        );
      }
    }

    const contacts = Array.isArray(dto.contacts)
      ? dto.contacts.map((c) => c.trim()).filter((c) => c.length > 0)
      : [];

    const clientId = `${OBV3_CLIENT_ID_PREFIX}${randomBytes(12).toString("hex")}`;
    const isConfidential = tokenEndpointAuthMethod !== "none";
    const clientSecret = isConfidential
      ? `${OBV3_CLIENT_SECRET_PREFIX}${randomBytes(24).toString("base64url")}`
      : null;
    const clientSecretHash = clientSecret ? sha256Hex(clientSecret) : null;

    const created = await this.obv3OAuthRepository.createClient({
      clientId,
      clientSecretHash,
      clientName,
      clientUri: parsedClientUri.toString(),
      logoUri,
      tosUri,
      policyUri,
      softwareId: dto.software_id?.trim() || null,
      softwareVersion: dto.software_version?.trim() || null,
      contacts,
      redirectUris,
      grantTypes,
      responseTypes,
      tokenEndpointAuthMethod,
      scope: normalizedScope,
      registrationIpHash: clientIp ? sha256Hex(clientIp) : null,
    });

    const issuedAtEpoch = Math.floor(created.createdAt.getTime() / 1000);
    return {
      client_id: created.clientId,
      client_id_issued_at: issuedAtEpoch,
      ...(clientSecret
        ? {
            client_secret: clientSecret,
            client_secret_expires_at: 0,
          }
        : {}),
      client_name: created.clientName,
      client_uri: created.clientUri,
      redirect_uris: created.redirectUris,
      ...(created.logoUri ? { logo_uri: created.logoUri } : {}),
      ...(created.tosUri ? { tos_uri: created.tosUri } : {}),
      ...(created.policyUri ? { policy_uri: created.policyUri } : {}),
      ...(created.softwareId ? { software_id: created.softwareId } : {}),
      ...(created.softwareVersion ? { software_version: created.softwareVersion } : {}),
      ...(created.contacts.length > 0 ? { contacts: created.contacts } : {}),
      grant_types: created.grantTypes,
      response_types: created.responseTypes,
      token_endpoint_auth_method: created.tokenEndpointAuthMethod,
      ...(created.scope ? { scope: created.scope } : {}),
    };
  }

  async isRegisteredActiveClient(clientId: string): Promise<boolean> {
    if (!clientId || !clientId.startsWith(OBV3_CLIENT_ID_PREFIX)) {
      return false;
    }
    const client = await this.obv3OAuthRepository.findActiveClientPublicByClientId(clientId);
    return client !== null;
  }

  /**
   * Validates GET /ims/ob/v3p0/oauth/authorize request and returns either
   * a frontend consent redirect URL or an RFC 6749 error redirect back to validated redirect_uri.
   */
  async prepareAuthorizeRedirect(query: {
    client_id?: string;
    redirect_uri?: string;
    response_type?: string;
    scope?: string;
    state?: string;
    code_challenge?: string;
    code_challenge_method?: string;
  }): Promise<{ redirectUrl: string }> {
    const clientId = query.client_id?.trim();
    const redirectUri = query.redirect_uri?.trim();

    if (!clientId || !redirectUri) {
      throw new Obv3OAuthProtocolException(
        "invalid_request",
        "client_id and redirect_uri are required.",
      );
    }

    const client = await this.obv3OAuthRepository.findActiveClientPublicByClientId(clientId);
    if (!client) {
      throw new Obv3OAuthProtocolException("invalid_client", "Unknown or revoked OAuth client_id.");
    }
    if (!client.redirectUris.includes(redirectUri)) {
      throw new Obv3OAuthProtocolException(
        "invalid_redirect_uri",
        "redirect_uri does not match any registered redirect_uris for this client.",
      );
    }

    const buildErrorRedirect = (error: string, description: string): { redirectUrl: string } => {
      const params: Record<string, string> = {
        error,
        error_description: description,
      };
      if (query.state && query.state.trim().length > 0) {
        params.state = query.state.trim();
      }
      return { redirectUrl: appendRedirectParams(redirectUri, params) };
    };

    if (query.response_type !== "code") {
      return buildErrorRedirect(
        "unsupported_response_type",
        'Only response_type="code" is supported.',
      );
    }

    let requestedScopes: Obv3OAuthScope[];
    try {
      requestedScopes = parseScopes(query.scope);
    } catch (err) {
      return buildErrorRedirect(
        "invalid_scope",
        err instanceof Error ? err.message : "Invalid scope.",
      );
    }

    if (requestedScopes.length === 0) {
      return buildErrorRedirect(
        "invalid_scope",
        "At least one valid OB 3.0 scope must be requested.",
      );
    }

    if (client.scope) {
      const allowedClientScopes = new Set(client.scope.split(/\s+/).filter(Boolean));
      for (const s of requestedScopes) {
        if (!allowedClientScopes.has(s)) {
          return buildErrorRedirect(
            "invalid_scope",
            `Scope "${s}" was not registered for this client.`,
          );
        }
      }
    }

    const codeChallenge = query.code_challenge?.trim() || undefined;
    const codeChallengeMethod = query.code_challenge_method?.trim() || undefined;
    if (client.tokenEndpointAuthMethod === "none" && !codeChallenge) {
      return buildErrorRedirect(
        "invalid_request",
        "Public OAuth clients must provide a PKCE S256 code_challenge.",
      );
    }
    if (codeChallenge) {
      if (codeChallengeMethod !== "S256" || !PKCE_CHALLENGE_REGEX.test(codeChallenge)) {
        return buildErrorRedirect(
          "invalid_request",
          'PKCE requires code_challenge_method="S256" and a valid base64url code_challenge.',
        );
      }
    }

    const frontendConsentUrl = new URL(`${getCanonicalFrontendOrigin()}/backpack/oauth/authorize`);
    frontendConsentUrl.searchParams.set("client_id", client.clientId);
    frontendConsentUrl.searchParams.set("redirect_uri", redirectUri);
    frontendConsentUrl.searchParams.set("response_type", "code");
    frontendConsentUrl.searchParams.set("scope", requestedScopes.join(" "));
    if (query.state && query.state.trim().length > 0) {
      frontendConsentUrl.searchParams.set("state", query.state.trim());
    }
    if (codeChallenge) {
      frontendConsentUrl.searchParams.set("code_challenge", codeChallenge);
      frontendConsentUrl.searchParams.set("code_challenge_method", "S256");
    }

    return { redirectUrl: frontendConsentUrl.toString() };
  }

  /**
   * Returns client & scope metadata for the authenticated learner consent UI.
   */
  async getAuthorizeContext(
    learnerProfileId: string,
    query: {
      client_id?: string;
      redirect_uri?: string;
      response_type?: string;
      scope?: string;
      state?: string;
      code_challenge?: string;
      code_challenge_method?: string;
    },
  ): Promise<Obv3AuthorizeContextDto> {
    const profile = await this.learnerProfileRepository.findActiveById(learnerProfileId);
    if (!profile) {
      throw new Obv3OAuthProtocolException(
        "access_denied",
        "Learner profile is not active.",
        HttpStatus.UNAUTHORIZED,
      );
    }

    const clientId = query.client_id?.trim();
    const redirectUri = query.redirect_uri?.trim();

    if (!clientId || !redirectUri) {
      throw new Obv3OAuthProtocolException(
        "invalid_request",
        "client_id and redirect_uri are required.",
      );
    }

    const client = await this.obv3OAuthRepository.findActiveClientPublicByClientId(clientId);
    if (!client || !client.redirectUris.includes(redirectUri)) {
      throw new Obv3OAuthProtocolException(
        "invalid_client",
        "Unknown OAuth client or unregistered redirect_uri.",
      );
    }

    if (query.response_type !== "code") {
      throw new Obv3OAuthProtocolException(
        "unsupported_response_type",
        'Only response_type="code" is supported.',
      );
    }

    const requestedScopes = parseScopes(query.scope);
    if (requestedScopes.length === 0) {
      throw new Obv3OAuthProtocolException(
        "invalid_scope",
        "At least one valid OB 3.0 scope is required.",
      );
    }

    if (client.scope) {
      const allowedClientScopes = new Set(client.scope.split(/\s+/).filter(Boolean));
      for (const s of requestedScopes) {
        if (!allowedClientScopes.has(s)) {
          throw new Obv3OAuthProtocolException(
            "invalid_scope",
            `Scope "${s}" is not permitted for this client.`,
          );
        }
      }
    }

    const codeChallenge = query.code_challenge?.trim() || null;
    const codeChallengeMethod = query.code_challenge_method?.trim() || null;
    if (client.tokenEndpointAuthMethod === "none" && !codeChallenge) {
      throw new Obv3OAuthProtocolException(
        "invalid_request",
        "PKCE S256 code_challenge is required for public clients.",
      );
    }
    if (
      codeChallenge &&
      (codeChallengeMethod !== "S256" || !PKCE_CHALLENGE_REGEX.test(codeChallenge))
    ) {
      throw new Obv3OAuthProtocolException(
        "invalid_request",
        'PKCE requires code_challenge_method="S256" and a valid code_challenge.',
      );
    }

    return {
      client: {
        clientId: client.clientId,
        clientName: client.clientName,
        clientUri: client.clientUri,
        logoUri: client.logoUri,
        tosUri: client.tosUri,
        policyUri: client.policyUri,
      },
      redirectUri,
      requestedScopes,
      state: query.state?.trim() || null,
      codeChallenge,
      codeChallengeMethod: codeChallenge ? "S256" : null,
      learner: {
        id: profile.id,
        email: profile.email,
        displayName: profile.displayName,
      },
    };
  }

  /**
   * Records learner approval/denial on /backpack/oauth/authorize and returns the OAuth callback URL
   * containing `?code=...&scope=...&state=...` (OB-30 §7.1.2.2) or `error=access_denied`.
   */
  async submitAuthorizeDecision(
    learnerProfileId: string,
    dto: Obv3AuthorizeDecisionDto,
  ): Promise<{ redirectUrl: string }> {
    const context = await this.getAuthorizeContext(learnerProfileId, {
      client_id: dto.client_id,
      redirect_uri: dto.redirect_uri,
      response_type: dto.response_type,
      scope: dto.scope,
      state: dto.state,
      code_challenge: dto.code_challenge,
      code_challenge_method: dto.code_challenge_method,
    });

    if (!dto.approved) {
      const params: Record<string, string> = {
        error: "access_denied",
        error_description: "The learner denied the authorization request.",
      };
      if (context.state) {
        params.state = context.state;
      }
      return { redirectUrl: appendRedirectParams(context.redirectUri, params) };
    }

    const rawCode = `${OBV3_AUTH_CODE_PREFIX}${randomBytes(24).toString("base64url")}`;
    const codeHash = sha256Hex(rawCode);
    const grantedScopes = context.requestedScopes;

    await this.obv3OAuthRepository.createAuthorizationCode({
      codeHash,
      clientId: context.client.clientId,
      learnerProfileId: context.learner.id,
      scopes: grantedScopes,
      redirectUri: context.redirectUri,
      codeChallenge: context.codeChallenge,
      codeChallengeMethod: context.codeChallengeMethod,
      state: context.state,
      expiresAt: new Date(Date.now() + AUTH_CODE_TTL_MS),
    });

    const params: Record<string, string> = {
      code: rawCode,
      scope: grantedScopes.join(" "),
    };
    if (context.state) {
      params.state = context.state;
    }

    return { redirectUrl: appendRedirectParams(context.redirectUri, params) };
  }

  private async authenticateClientForEndpoint(
    dto: { client_id?: string; client_secret?: string },
    authorizationHeader?: string,
  ): Promise<Obv3OAuthClientAuthRecord> {
    const basic = parseBasicAuthHeader(authorizationHeader);
    if (authorizationHeader && !basic) {
      throw new Obv3OAuthProtocolException(
        "invalid_client",
        "Malformed HTTP Basic Authorization header.",
        HttpStatus.UNAUTHORIZED,
        true,
      );
    }

    const bodyClientId = dto.client_id?.trim() || undefined;
    const bodyClientSecret = dto.client_secret?.trim() || undefined;

    if (basic && bodyClientId && basic.clientId !== bodyClientId) {
      throw new Obv3OAuthProtocolException(
        "invalid_client",
        "Conflicting client_id between HTTP Basic header and request body.",
        HttpStatus.UNAUTHORIZED,
        true,
      );
    }

    const clientId = basic?.clientId ?? bodyClientId;
    if (!clientId) {
      throw new Obv3OAuthProtocolException(
        "invalid_client",
        "Client authentication required (client_id missing).",
        HttpStatus.UNAUTHORIZED,
        true,
      );
    }

    const client = await this.obv3OAuthRepository.findActiveClientForAuthByClientId(clientId);
    if (!client || client.revokedAt !== null) {
      throw new Obv3OAuthProtocolException(
        "invalid_client",
        "Unknown or revoked OAuth client.",
        HttpStatus.UNAUTHORIZED,
        true,
      );
    }

    if (client.tokenEndpointAuthMethod === "none") {
      if (basic || bodyClientSecret) {
        throw new Obv3OAuthProtocolException(
          "invalid_client",
          "Public OAuth client must not send client_secret.",
          HttpStatus.UNAUTHORIZED,
        );
      }
      return client;
    }

    const suppliedSecret = basic?.clientSecret ?? bodyClientSecret;
    if (!suppliedSecret || !client.clientSecretHash) {
      throw new Obv3OAuthProtocolException(
        "invalid_client",
        "Client secret authentication failed.",
        HttpStatus.UNAUTHORIZED,
        true,
      );
    }

    const suppliedHash = sha256Hex(suppliedSecret);
    if (!constantTimeHexEqual(suppliedHash, client.clientSecretHash)) {
      throw new Obv3OAuthProtocolException(
        "invalid_client",
        "Invalid client_secret.",
        HttpStatus.UNAUTHORIZED,
        true,
      );
    }

    return client;
  }

  /**
   * POST /ims/ob/v3p0/oauth/token (`authorization_code` and `refresh_token` grants).
   */
  async exchangeToken(
    dto: Obv3OAuthTokenRequestDto,
    authorizationHeader?: string,
  ): Promise<Record<string, unknown>> {
    const client = await this.authenticateClientForEndpoint(dto, authorizationHeader);
    const now = new Date();

    if (dto.grant_type === "authorization_code") {
      const rawCode = dto.code?.trim();
      const redirectUri = dto.redirect_uri?.trim();
      if (!rawCode || !redirectUri) {
        throw new Obv3OAuthProtocolException(
          "invalid_request",
          'authorization_code grant requires "code" and "redirect_uri".',
        );
      }

      const codeHash = sha256Hex(rawCode);
      const codeRow = await this.obv3OAuthRepository.findAuthorizationCodeByHash(codeHash);
      if (!codeRow) {
        throw new Obv3OAuthProtocolException("invalid_grant", "Invalid authorization code.");
      }

      // OB-30 §7.1.2.2: Replay detection revokes any tokens issued under this code's family
      if (codeRow.usedAt !== null) {
        if (codeRow.tokenFamilyId) {
          await this.obv3OAuthRepository.revokeTokenFamily(codeRow.tokenFamilyId, now);
        }
        throw new Obv3OAuthProtocolException(
          "invalid_grant",
          "Authorization code has already been redeemed; associated token family revoked.",
        );
      }

      if (
        codeRow.expiresAt.getTime() <= now.getTime() ||
        codeRow.clientId !== client.clientId ||
        codeRow.redirectUri !== redirectUri
      ) {
        throw new Obv3OAuthProtocolException(
          "invalid_grant",
          "Authorization code is expired or does not match client/redirect_uri.",
        );
      }

      // PKCE S256 verification whenever code_challenge was bound or client is public
      if (codeRow.codeChallenge || client.tokenEndpointAuthMethod === "none") {
        const verifier = dto.code_verifier?.trim();
        if (!verifier || !PKCE_VERIFIER_REGEX.test(verifier) || !codeRow.codeChallenge) {
          throw new Obv3OAuthProtocolException(
            "invalid_grant",
            "Missing or invalid PKCE code_verifier.",
          );
        }
        const computedChallenge = createHash("sha256")
          .update(verifier, "ascii")
          .digest("base64url");
        if (!constantTimeHexEqual(sha256Hex(computedChallenge), sha256Hex(codeRow.codeChallenge))) {
          throw new Obv3OAuthProtocolException("invalid_grant", "PKCE code_verifier mismatch.");
        }
      }

      // Optional scope narrowing per OB-30 §7.1.2.3 Example 23
      let grantedScopes = codeRow.scopes as Obv3OAuthScope[];
      if (dto.scope && dto.scope.trim().length > 0) {
        const requested = parseScopes(dto.scope);
        const approvedSet = new Set(codeRow.scopes);
        for (const s of requested) {
          if (!approvedSet.has(s)) {
            throw new Obv3OAuthProtocolException(
              "invalid_scope",
              `Requested scope "${s}" exceeds scopes approved for this authorization code.`,
            );
          }
        }
        grantedScopes = requested;
      }

      const activeLearner = await this.learnerProfileRepository.findActiveById(
        codeRow.learnerProfileId,
      );
      if (!activeLearner) {
        throw new Obv3OAuthProtocolException(
          "invalid_grant",
          "Learner account is no longer active.",
        );
      }

      const familyId = randomUUID();
      const rawAccessToken = `${OBV3_ACCESS_TOKEN_PREFIX}${randomBytes(24).toString("base64url")}`;
      const rawRefreshToken = `${OBV3_REFRESH_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
      const includeRefresh = grantedScopes.includes(OBV3_OAUTH_SCOPES.OFFLINE_ACCESS);
      const accessExpiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000);
      const refreshExpiresAt = includeRefresh
        ? new Date(now.getTime() + REFRESH_TOKEN_TTL_MS)
        : accessExpiresAt;

      const codeRedeemOutcome = await this.prisma.$transaction(async (tx) => {
        const consumed = await this.obv3OAuthRepository.consumeAuthorizationCodeAtomically(
          codeRow.id,
          now,
          familyId,
          tx,
        );
        if (!consumed) {
          const refreshedRow = await this.obv3OAuthRepository.findAuthorizationCodeByHash(
            codeHash,
            tx,
          );
          return {
            consumed: false as const,
            replayFamilyId: refreshedRow?.tokenFamilyId ?? null,
          };
        }

        await this.obv3OAuthRepository.createToken(
          {
            familyId,
            clientId: client.clientId,
            learnerProfileId: activeLearner.id,
            scopes: grantedScopes,
            accessTokenPrefix: rawAccessToken.slice(0, 20),
            accessTokenHash: sha256Hex(rawAccessToken),
            refreshTokenHash: sha256Hex(rawRefreshToken),
            accessExpiresAt,
            refreshExpiresAt,
          },
          tx,
        );
        return { consumed: true as const };
      });

      if (!codeRedeemOutcome.consumed) {
        // Revoke family OUTSIDE the transaction so concurrent code replay revocation commits cleanly
        if (codeRedeemOutcome.replayFamilyId) {
          await this.obv3OAuthRepository.revokeTokenFamily(codeRedeemOutcome.replayFamilyId, now);
        }
        throw new Obv3OAuthProtocolException(
          "invalid_grant",
          "Authorization code has already been redeemed.",
        );
      }

      return {
        access_token: rawAccessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        ...(includeRefresh ? { refresh_token: rawRefreshToken } : {}),
        scope: grantedScopes.join(" "),
      };
    }

    if (dto.grant_type === "refresh_token") {
      const rawRefresh = dto.refresh_token?.trim();
      if (!rawRefresh) {
        throw new Obv3OAuthProtocolException(
          "invalid_request",
          'refresh_token grant requires "refresh_token".',
        );
      }
      if (!client.grantTypes.includes("refresh_token")) {
        throw new Obv3OAuthProtocolException(
          "unauthorized_client",
          "Client is not authorized for refresh_token grant.",
        );
      }

      const tokenRow = await this.obv3OAuthRepository.findTokenByRefreshHash(sha256Hex(rawRefresh));
      if (!tokenRow || tokenRow.clientId !== client.clientId) {
        throw new Obv3OAuthProtocolException("invalid_grant", "Invalid refresh token.");
      }

      if (!tokenRow.scopes.includes(OBV3_OAUTH_SCOPES.OFFLINE_ACCESS)) {
        throw new Obv3OAuthProtocolException(
          "invalid_grant",
          "Refresh token was not granted offline_access scope.",
        );
      }

      // Reuse detection: if already revoked or rotated, revoke the entire token family immediately
      if (tokenRow.revokedAt !== null || tokenRow.replacedByTokenId !== null) {
        await this.obv3OAuthRepository.revokeTokenFamily(tokenRow.familyId, now);
        throw new Obv3OAuthProtocolException(
          "invalid_grant",
          "Refresh token reuse detected; token family revoked.",
        );
      }

      if (tokenRow.refreshExpiresAt.getTime() <= now.getTime()) {
        throw new Obv3OAuthProtocolException("invalid_grant", "Refresh token has expired.");
      }

      if (tokenRow.learnerProfile.deletedAt !== null) {
        await this.obv3OAuthRepository.revokeTokenFamily(tokenRow.familyId, now);
        throw new Obv3OAuthProtocolException(
          "invalid_grant",
          "Learner account is no longer active.",
        );
      }

      // Optional scope narrowing per OB-30 §7.2.1 Example 27
      let nextScopes = tokenRow.scopes as Obv3OAuthScope[];
      if (dto.scope && dto.scope.trim().length > 0) {
        const requested = parseScopes(dto.scope);
        const grantedSet = new Set(tokenRow.scopes);
        for (const s of requested) {
          if (!grantedSet.has(s)) {
            throw new Obv3OAuthProtocolException(
              "invalid_scope",
              `Requested scope "${s}" exceeds original refresh token grant.`,
            );
          }
        }
        nextScopes = requested;
      }

      const nextTokenId = generatePrefixedId("oot");
      const rawAccessToken = `${OBV3_ACCESS_TOKEN_PREFIX}${randomBytes(24).toString("base64url")}`;
      const rawRefreshToken = `${OBV3_REFRESH_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
      const includeRefresh = nextScopes.includes(OBV3_OAUTH_SCOPES.OFFLINE_ACCESS);
      const accessExpiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000);
      const refreshExpiresAt = includeRefresh
        ? new Date(now.getTime() + REFRESH_TOKEN_TTL_MS)
        : accessExpiresAt;

      const rotated = await this.prisma.$transaction(async (tx) => {
        const claimed = await this.obv3OAuthRepository.markTokenReplacedAtomically(
          tokenRow.id,
          nextTokenId,
          now,
          tx,
        );
        if (!claimed) {
          return false;
        }

        await this.obv3OAuthRepository.createToken(
          {
            id: nextTokenId,
            familyId: tokenRow.familyId,
            clientId: client.clientId,
            learnerProfileId: tokenRow.learnerProfileId,
            scopes: nextScopes,
            accessTokenPrefix: rawAccessToken.slice(0, 20),
            accessTokenHash: sha256Hex(rawAccessToken),
            refreshTokenHash: sha256Hex(rawRefreshToken),
            accessExpiresAt,
            refreshExpiresAt,
          },
          tx,
        );
        return true;
      });

      if (!rotated) {
        // Revoke family OUTSIDE the transaction so concurrent refresh replay revocation commits cleanly
        await this.obv3OAuthRepository.revokeTokenFamily(tokenRow.familyId, now);
        throw new Obv3OAuthProtocolException(
          "invalid_grant",
          "Refresh token reuse detected; token family revoked.",
        );
      }

      return {
        access_token: rawAccessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        ...(includeRefresh ? { refresh_token: rawRefreshToken } : {}),
        scope: nextScopes.join(" "),
      };
    }

    throw new Obv3OAuthProtocolException(
      "unsupported_grant_type",
      `Unsupported grant_type "${dto.grant_type}".`,
    );
  }

  /**
   * POST /ims/ob/v3p0/oauth/revoke (RFC 7009 + OB-30 §7.3.2).
   */
  async revokeToken(
    dto: Obv3OAuthRevokeRequestDto,
    authorizationHeader?: string,
  ): Promise<{ revoked: true }> {
    const client = await this.authenticateClientForEndpoint(dto, authorizationHeader);

    if (
      dto.token_type_hint !== undefined &&
      dto.token_type_hint !== "access_token" &&
      dto.token_type_hint !== "refresh_token"
    ) {
      throw new Obv3OAuthProtocolException(
        "unsupported_token_type",
        `Unsupported token_type_hint "${dto.token_type_hint}". Expected "access_token" or "refresh_token".`,
      );
    }

    const tokenHash = sha256Hex(dto.token.trim());
    const matched =
      dto.token_type_hint === "refresh_token"
        ? ((await this.obv3OAuthRepository.findTokenByRefreshHash(tokenHash)) ??
          (await this.obv3OAuthRepository.findTokenByAccessHash(tokenHash)))
        : ((await this.obv3OAuthRepository.findTokenByAccessHash(tokenHash)) ??
          (await this.obv3OAuthRepository.findTokenByRefreshHash(tokenHash)));

    if (matched && matched.clientId === client.clientId) {
      await this.obv3OAuthRepository.revokeTokenFamily(matched.familyId, new Date());
    }

    return { revoked: true };
  }

  /**
   * Bearer token verification for `Obv3OAuthGuard` on `/ims/ob/v3p0/*` protected endpoints.
   * Enforces strict `cred_obv3_at_` prefix isolation, expiry, revocation, rotation, scope, and `learnerProfile.deletedAt === null`.
   */
  async authenticateAccessToken(
    rawToken: string,
    requiredScope: Obv3OAuthScope,
  ): Promise<AuthenticatedObv3TokenContext> {
    const trimmed = rawToken.trim();
    if (!trimmed.startsWith(OBV3_ACCESS_TOKEN_PREFIX)) {
      throw new Obv3ApiException(HttpStatus.UNAUTHORIZED, "Invalid or unrecognized bearer token.", {
        minorCode: "unauthorized",
        wwwAuthenticate: 'Bearer realm="credify-obv3", error="invalid_token"',
      });
    }

    const tokenRow = await this.obv3OAuthRepository.findTokenByAccessHash(sha256Hex(trimmed));
    const now = new Date();
    if (
      !tokenRow ||
      tokenRow.revokedAt !== null ||
      tokenRow.replacedByTokenId !== null ||
      tokenRow.accessExpiresAt.getTime() <= now.getTime() ||
      tokenRow.client.revokedAt !== null ||
      tokenRow.learnerProfile.deletedAt !== null
    ) {
      throw new Obv3ApiException(
        HttpStatus.UNAUTHORIZED,
        "Access token is invalid, expired, or revoked.",
        {
          minorCode: "unauthorized",
          wwwAuthenticate: 'Bearer realm="credify-obv3", error="invalid_token"',
        },
      );
    }

    const scopes = tokenRow.scopes as Obv3OAuthScope[];
    if (!scopes.includes(requiredScope)) {
      throw new Obv3ApiException(
        HttpStatus.FORBIDDEN,
        `Missing required OB 3.0 OAuth scope "${requiredScope}".`,
        {
          minorCode: "forbidden",
          wwwAuthenticate: `Bearer realm="credify-obv3", error="insufficient_scope", scope="${requiredScope}"`,
        },
      );
    }

    await this.obv3OAuthRepository.touchTokenLastUsed(tokenRow.id, now).catch(() => undefined);

    return {
      tokenId: tokenRow.id,
      familyId: tokenRow.familyId,
      clientId: tokenRow.clientId,
      scopes,
      learnerProfile: {
        id: tokenRow.learnerProfile.id,
        email: tokenRow.learnerProfile.email,
        username: tokenRow.learnerProfile.username,
        displayName: tokenRow.learnerProfile.displayName,
        headline: tokenRow.learnerProfile.headline,
        bio: tokenRow.learnerProfile.bio,
        avatarUrl: tokenRow.learnerProfile.avatarUrl,
        linkedinUrl: tokenRow.learnerProfile.linkedinUrl,
        websiteUrl: tokenRow.learnerProfile.websiteUrl,
        learnerDid: tokenRow.learnerProfile.learnerDid,
        isPublic: tokenRow.learnerProfile.isPublic,
      },
    };
  }

  async listConnectedGrants(learnerProfileId: string): Promise<Obv3ConnectedAppGrantDto[]> {
    const rows = await this.obv3OAuthRepository.listActiveGrantsForLearner(
      learnerProfileId,
      new Date(),
    );
    const byFamily = new Map<string, Obv3ConnectedAppGrantDto>();

    for (const row of rows) {
      if (byFamily.has(row.familyId)) {
        continue;
      }
      byFamily.set(row.familyId, {
        familyId: row.familyId,
        clientId: row.clientId,
        clientName: row.client.clientName,
        clientUri: row.client.clientUri,
        logoUri: row.client.logoUri,
        scopes: row.scopes as Obv3OAuthScope[],
        lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
        refreshExpiresAt: row.refreshExpiresAt.toISOString(),
      });
    }

    return Array.from(byFamily.values());
  }

  async revokeConnectedGrant(
    learnerProfileId: string,
    familyId: string,
  ): Promise<{ revoked: true }> {
    const count = await this.obv3OAuthRepository.revokeTokenFamilyForLearner(
      learnerProfileId,
      familyId,
      new Date(),
    );
    if (count === 0) {
      throw new Obv3OAuthProtocolException(
        "invalid_request",
        "Connected application grant not found.",
        HttpStatus.NOT_FOUND,
      );
    }
    return { revoked: true };
  }
}
