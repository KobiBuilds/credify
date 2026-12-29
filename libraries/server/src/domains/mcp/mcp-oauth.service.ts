import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import {
  ALL_API_KEY_SCOPES,
  generatePrefixedId,
  type ApiKeyModeValue,
  type ApiKeyScope,
  type McpAuthorizeContextDto,
  type McpAuthorizeOrgTargetDto,
  type McpConnectedGrantDto,
  type McpOAuthAuthorizationServerMetadataDto,
  type McpOAuthProtectedResourceMetadataDto,
  type McpTokenEndpointAuthMethod,
} from "@credify/helpers";
import type { ApiKeyMode } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import {
  McpOAuthRepository,
  type McpOAuthClientAuthRecord,
} from "../../database/repositories/mcp-oauth.repository.js";
import { UserRepository } from "../../database/repositories/user.repository.js";
import type {
  AuthorizeDecisionDto,
  OAuthRevokeRequestDto,
  OAuthTokenRequestDto,
  RegisterMcpOAuthClientDto,
} from "../../dtos/mcp/mcp-oauth.dto.js";
import { API_KEY_SCOPE_TO_PERMISSION } from "../b2b/api-keys.service.js";
import { EmailVerificationGateService } from "../auth/email-verification-gate.service.js";
import { BillingService } from "../billing/billing.service.js";
import { createUserSuspendedException } from "../billing/suspension.exceptions.js";
import {
  OrganizationsService,
  type OrganizationContext,
} from "../organizations/organizations.service.js";
import type { Permission } from "../rbac/rbac.constants.js";
import { WorkspacesService, type WorkspaceContext } from "../workspaces/workspaces.service.js";
import { McpOAuthProtocolException } from "./mcp-oauth.exception.js";
import { McpSessionService } from "./mcp-session.service.js";

function isSuspensionForbiddenException(err: unknown): boolean {
  if (!(err instanceof ForbiddenException)) {
    return false;
  }
  const res = err.getResponse();
  if (typeof res !== "object" || res === null || !("code" in res)) {
    return false;
  }
  const code = (res as { code?: unknown }).code;
  return code === "ORGANIZATION_SUSPENDED" || code === "USER_SUSPENDED";
}

const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const ACCESS_TOKEN_TTL_SECONDS = 3600; // 1 hour
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const PKCE_CHALLENGE_REGEX = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER_REGEX = /^[A-Za-z0-9._~-]{43,128}$/;
const ALLOWED_GRANT_TYPES = new Set(["authorization_code", "refresh_token"]);
const ALLOWED_NATIVE_REDIRECT_SCHEMES = new Set(["cursor:", "claude:"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const PROCESS_IP_SALT = randomBytes(16).toString("hex");

export interface AuthenticatedMcpPrincipal {
  authType: "api-key" | "oauth";
  principalKey: string;
  mode: ApiKeyModeValue;
  scopes: ApiKeyScope[];
  orgContext: OrganizationContext;
  workspaceContext: WorkspaceContext;
  userId: string | null;
  apiKeyId: string | null;
  oauthFamilyId: string | null;
  oauthClientId: string | null;
}

export interface RegisteredMcpOAuthClientResponse {
  client_id: string;
  client_secret?: string;
  client_secret_expires_at?: number;
  client_id_issued_at: number;
  client_name: string;
  client_uri?: string;
  logo_uri?: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: McpTokenEndpointAuthMethod;
  scope?: string;
}

export interface OAuthTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export function hashMcpToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function isMcpOAuthAccessToken(token: string): boolean {
  return token.startsWith("cred_mcp_live_") || token.startsWith("cred_mcp_test_");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function computeS256Challenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
}

const MCP_GRANTABLE_SCOPES: readonly ApiKeyScope[] = ALL_API_KEY_SCOPES.filter(
  (scope) => !API_KEY_SCOPE_TO_PERMISSION[scope].startsWith("org:"),
);

function parseSpaceDelimitedScopes(raw: string | undefined | null): ApiKeyScope[] {
  if (!raw || !raw.trim()) {
    return [];
  }
  const seen = new Set<ApiKeyScope>();
  const allowed = new Set<string>(MCP_GRANTABLE_SCOPES);
  for (const part of raw.trim().split(/\s+/)) {
    if (allowed.has(part)) {
      seen.add(part as ApiKeyScope);
    }
  }
  return Array.from(seen);
}

function validateStrictScopeString(raw: string | undefined | null): ApiKeyScope[] {
  if (!raw || !raw.trim()) {
    return [];
  }
  const allowed = new Set<string>(MCP_GRANTABLE_SCOPES);
  const result: ApiKeyScope[] = [];
  for (const part of raw.trim().split(/\s+/)) {
    if (!allowed.has(part)) {
      throw new McpOAuthProtocolException(
        "invalid_scope",
        `Unsupported OAuth scope "${part}".`,
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!result.includes(part as ApiKeyScope)) {
      result.push(part as ApiKeyScope);
    }
  }
  return result;
}

export function validateOAuthRedirectUri(rawUri: string): string {
  const trimmed = rawUri.trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.includes("*") || trimmed.includes("#")) {
    throw new McpOAuthProtocolException(
      "invalid_redirect_uri",
      `Redirect URI "${rawUri}" is invalid (wildcards and fragments are forbidden).`,
      HttpStatus.BAD_REQUEST,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new McpOAuthProtocolException(
      "invalid_redirect_uri",
      `Redirect URI "${rawUri}" is not a valid URL.`,
      HttpStatus.BAD_REQUEST,
    );
  }

  if (parsed.username || parsed.password || parsed.hash) {
    throw new McpOAuthProtocolException(
      "invalid_redirect_uri",
      "Redirect URIs must not include credentials or fragments.",
      HttpStatus.BAD_REQUEST,
    );
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === "https:") {
    if (!parsed.hostname) {
      throw new McpOAuthProtocolException(
        "invalid_redirect_uri",
        "HTTPS redirect URI must include a hostname.",
        HttpStatus.BAD_REQUEST,
      );
    }
    return trimmed;
  }

  if (protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    if (!LOOPBACK_HOSTS.has(host)) {
      throw new McpOAuthProtocolException(
        "invalid_redirect_uri",
        "Non-HTTPS redirect URIs are only permitted for loopback hosts (localhost / 127.0.0.1).",
        HttpStatus.BAD_REQUEST,
      );
    }
    return trimmed;
  }

  if (ALLOWED_NATIVE_REDIRECT_SCHEMES.has(protocol)) {
    return trimmed;
  }

  throw new McpOAuthProtocolException(
    "invalid_redirect_uri",
    `Unsupported redirect URI scheme "${protocol}".`,
    HttpStatus.BAD_REQUEST,
  );
}

function validateOptionalMetadataUrl(rawUrl: string | undefined, fieldName: string): string | null {
  if (!rawUrl || !rawUrl.trim()) {
    return null;
  }
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new McpOAuthProtocolException(
      "invalid_client_metadata",
      `${fieldName} must be a valid URL.`,
      HttpStatus.BAD_REQUEST,
    );
  }
  const protocol = parsed.protocol.toLowerCase();
  const isLocalHttp = protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  if (protocol !== "https:" && !isLocalHttp) {
    throw new McpOAuthProtocolException(
      "invalid_client_metadata",
      `${fieldName} must use https:// (or http://localhost in development).`,
      HttpStatus.BAD_REQUEST,
    );
  }
  return trimmed;
}

export function extractBasicAuthCredentials(
  authorizationHeader: string | undefined,
): { clientId: string; clientSecret: string } | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = authorizationHeader.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!match) {
    return null;
  }
  try {
    const decoded = Buffer.from(match[1], "base64").toString("utf8");
    const colonIdx = decoded.indexOf(":");
    if (colonIdx <= 0) {
      return null;
    }
    const rawId = decoded.slice(0, colonIdx);
    const rawSecret = decoded.slice(colonIdx + 1);
    return {
      clientId: decodeURIComponent(rawId.replace(/\+/g, "%20")),
      clientSecret: decodeURIComponent(rawSecret.replace(/\+/g, "%20")),
    };
  } catch {
    return null;
  }
}

@Injectable()
export class McpOAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mcpOAuthRepository: McpOAuthRepository,
    private readonly userRepository: UserRepository,
    private readonly organizationsService: OrganizationsService,
    private readonly workspacesService: WorkspacesService,
    private readonly mcpSessionService: McpSessionService,
    @Optional() private readonly billingService?: BillingService,
    @Optional() private readonly emailVerificationGate?: EmailVerificationGateService,
  ) {}

  getApiBaseUrl(): string {
    return (process.env.API_BASE_URL?.trim() || "http://localhost:4000/api").replace(/\/+$/, "");
  }

  getApiOrigin(): string {
    const base = this.getApiBaseUrl();
    try {
      return new URL(base).origin;
    } catch {
      return "http://localhost:4000";
    }
  }

  getFrontendUrl(): string {
    return (
      process.env.FRONTEND_URL?.trim() ||
      process.env.MAIN_URL?.trim() ||
      "http://localhost:3000"
    ).replace(/\/+$/, "");
  }

  buildWwwAuthenticateHeader(): string {
    const apiOrigin = this.getApiOrigin();
    return `Bearer resource_metadata="${apiOrigin}/.well-known/oauth-protected-resource", scope="credentials:read designs:read achievements:read"`;
  }

  getProtectedResourceMetadata(): McpOAuthProtectedResourceMetadataDto {
    const apiBaseUrl = this.getApiBaseUrl();
    const apiOrigin = this.getApiOrigin();
    return {
      resource: `${apiBaseUrl}/mcp`,
      authorization_servers: [apiOrigin],
      scopes_supported: [...MCP_GRANTABLE_SCOPES],
      bearer_methods_supported: ["header"],
    };
  }

  getAuthorizationServerMetadata(): McpOAuthAuthorizationServerMetadataDto {
    const apiBaseUrl = this.getApiBaseUrl();
    const apiOrigin = this.getApiOrigin();
    const frontendUrl = this.getFrontendUrl();
    return {
      issuer: apiOrigin,
      authorization_endpoint: `${frontendUrl}/oauth/authorize`,
      token_endpoint: `${apiBaseUrl}/oauth/token`,
      registration_endpoint: `${apiBaseUrl}/oauth/register`,
      revocation_endpoint: `${apiBaseUrl}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: [...MCP_GRANTABLE_SCOPES],
    };
  }

  async registerClient(
    dto: RegisterMcpOAuthClientDto,
    clientIp?: string,
  ): Promise<RegisteredMcpOAuthClientResponse> {
    if (!Array.isArray(dto.redirect_uris) || dto.redirect_uris.length === 0) {
      throw new McpOAuthProtocolException(
        "invalid_redirect_uri",
        "At least one redirect_uri is required.",
        HttpStatus.BAD_REQUEST,
      );
    }

    const redirectUris = Array.from(
      new Set(dto.redirect_uris.map((uri) => validateOAuthRedirectUri(uri))),
    );

    const grantTypes =
      dto.grant_types && dto.grant_types.length > 0
        ? Array.from(new Set(dto.grant_types))
        : ["authorization_code", "refresh_token"];
    for (const gt of grantTypes) {
      if (!ALLOWED_GRANT_TYPES.has(gt)) {
        throw new McpOAuthProtocolException(
          "invalid_client_metadata",
          `Unsupported grant_type "${gt}".`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }
    if (!grantTypes.includes("authorization_code")) {
      throw new McpOAuthProtocolException(
        "invalid_client_metadata",
        'grant_types must include "authorization_code".',
        HttpStatus.BAD_REQUEST,
      );
    }

    const responseTypes =
      dto.response_types && dto.response_types.length > 0
        ? Array.from(new Set(dto.response_types))
        : ["code"];
    if (responseTypes.length !== 1 || responseTypes[0] !== "code") {
      throw new McpOAuthProtocolException(
        "invalid_client_metadata",
        'Only response_types=["code"] is supported.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const authMethod: McpTokenEndpointAuthMethod = dto.token_endpoint_auth_method ?? "none";
    const clientName = (dto.client_name?.trim() || "MCP Client").slice(0, 120);
    const clientUri = validateOptionalMetadataUrl(dto.client_uri, "client_uri");
    const logoUri = validateOptionalMetadataUrl(dto.logo_uri, "logo_uri");
    const validatedScopes = validateStrictScopeString(dto.scope);
    const scopeStr = validatedScopes.length > 0 ? validatedScopes.join(" ") : null;

    const clientId = `mcp_cid_${randomBytes(16).toString("hex")}`;
    const rawSecret =
      authMethod !== "none" ? `mcp_cs_${randomBytes(24).toString("hex")}` : undefined;
    const clientSecretHash = rawSecret ? hashMcpToken(rawSecret) : null;
    const registrationIpHash = clientIp
      ? createHash("sha256").update(`${PROCESS_IP_SALT}:${clientIp}`, "utf8").digest("hex")
      : null;

    const created = await this.mcpOAuthRepository.createClient({
      clientId,
      clientSecretHash,
      clientName,
      clientUri,
      logoUri,
      redirectUris,
      grantTypes,
      responseTypes,
      tokenEndpointAuthMethod: authMethod,
      scope: scopeStr,
      registrationIpHash,
    });

    return {
      client_id: created.clientId,
      ...(rawSecret
        ? {
            client_secret: rawSecret,
            client_secret_expires_at: 0,
          }
        : {}),
      client_id_issued_at: Math.floor(created.createdAt.getTime() / 1000),
      client_name: created.clientName,
      ...(created.clientUri ? { client_uri: created.clientUri } : {}),
      ...(created.logoUri ? { logo_uri: created.logoUri } : {}),
      redirect_uris: created.redirectUris,
      grant_types: created.grantTypes,
      response_types: created.responseTypes,
      token_endpoint_auth_method: created.tokenEndpointAuthMethod as McpTokenEndpointAuthMethod,
      ...(created.scope ? { scope: created.scope } : {}),
    };
  }

  async getAuthorizeContext(
    userId: string,
    query: {
      client_id?: string;
      redirect_uri?: string;
      response_type?: string;
      code_challenge?: string;
      code_challenge_method?: string;
      scope?: string;
      state?: string;
      resource?: string;
    },
  ): Promise<McpAuthorizeContextDto> {
    const clientId = query.client_id?.trim() ?? "";
    const redirectUri = query.redirect_uri?.trim() ?? "";
    const responseType = query.response_type?.trim() ?? "";
    const codeChallenge = query.code_challenge?.trim() ?? "";
    const codeChallengeMethod = query.code_challenge_method?.trim() ?? "";

    if (!clientId || !redirectUri) {
      throw new BadRequestException("client_id and redirect_uri are required.");
    }

    const client = await this.mcpOAuthRepository.findActiveClientPublicByClientId(clientId);
    if (!client) {
      throw new BadRequestException("Unknown or revoked OAuth client_id.");
    }

    if (!client.redirectUris.includes(redirectUri)) {
      throw new BadRequestException("redirect_uri does not match registered client redirect URIs.");
    }

    if (responseType !== "code") {
      throw new BadRequestException('Unsupported response_type; only "code" is supported.');
    }

    if (codeChallengeMethod !== "S256" || !PKCE_CHALLENGE_REGEX.test(codeChallenge)) {
      throw new BadRequestException("Valid PKCE S256 code_challenge is strictly required.");
    }

    const parsedRequested = parseSpaceDelimitedScopes(query.scope ?? client.scope);
    const requestedScopes: ApiKeyScope[] =
      parsedRequested.length > 0
        ? parsedRequested
        : ["credentials:read", "designs:read", "achievements:read"];

    const orgSummaries = await this.organizationsService.listUserOrganizations(userId);
    const eligibleTargets: McpAuthorizeOrgTargetDto[] = [];

    for (const orgSummary of orgSummaries) {
      const org = orgSummary.organization;
      try {
        const orgCtx = await this.organizationsService.getOrganizationContext(org.id, userId);
        const workspaces = await this.workspacesService.listWorkspaces(
          org.id,
          userId,
          orgCtx.role.key,
          orgCtx.permissions,
        );

        const wsTargets: McpAuthorizeOrgTargetDto["workspaces"] = [];
        for (const ws of workspaces) {
          try {
            const wsCtx = await this.workspacesService.resolveWorkspaceContext(
              org.id,
              ws.id,
              userId,
              orgCtx.role.key,
              orgCtx.permissions,
            );
            const permSet = new Set<string>(wsCtx.permissions);
            const allowedScopes = MCP_GRANTABLE_SCOPES.filter((scope) =>
              permSet.has(API_KEY_SCOPE_TO_PERMISSION[scope]),
            );
            wsTargets.push({
              workspaceId: ws.id,
              workspaceName: ws.name,
              workspaceSlug: ws.slug,
              allowedScopes,
            });
          } catch {
            // Skip inaccessible workspaces
          }
        }

        if (wsTargets.length > 0) {
          eligibleTargets.push({
            organizationId: org.id,
            organizationName: org.name,
            organizationSlug: org.slug,
            workspaces: wsTargets,
          });
        }
      } catch {
        // Skip inaccessible orgs
      }
    }

    return {
      client: {
        clientId: client.clientId,
        clientName: client.clientName,
        clientUri: client.clientUri,
        redirectUris: client.redirectUris,
      },
      requestedScopes,
      redirectUri,
      state: query.state?.trim() || null,
      codeChallenge,
      codeChallengeMethod: "S256",
      resource: query.resource?.trim() || null,
      eligibleTargets,
    };
  }

  async submitAuthorizeDecision(
    userId: string,
    dto: AuthorizeDecisionDto,
  ): Promise<{ redirectTo: string }> {
    const client = await this.mcpOAuthRepository.findActiveClientPublicByClientId(dto.clientId);
    if (!client) {
      throw new BadRequestException("Unknown or revoked OAuth client_id.");
    }
    if (!client.redirectUris.includes(dto.redirectUri)) {
      throw new BadRequestException("redirect_uri does not match registered client redirect URIs.");
    }

    const redirectUrl = new URL(dto.redirectUri);

    if (dto.decision === "deny") {
      redirectUrl.searchParams.set("error", "access_denied");
      redirectUrl.searchParams.set("error_description", "The user denied the authorization.");
      if (dto.state) {
        redirectUrl.searchParams.set("state", dto.state);
      }
      return { redirectTo: redirectUrl.toString() };
    }

    if (!dto.organizationId || !dto.workspaceId) {
      throw new BadRequestException("organizationId and workspaceId are required to approve.");
    }

    const requestedScopes = Array.from(new Set(dto.scopes ?? []));
    if (requestedScopes.length === 0) {
      throw new BadRequestException("At least one scope must be granted.");
    }

    let actorUser = null;
    if (typeof this.userRepository.findAuthStateById === "function") {
      const authState = await this.userRepository.findAuthStateById(userId);
      if (authState?.suspendedAt) {
        throw createUserSuspendedException();
      }
      actorUser = authState;
    } else if (typeof this.userRepository.findPublicById === "function") {
      actorUser = await this.userRepository.findPublicById(userId);
    }

    const mode: ApiKeyMode = dto.mode === "LIVE" ? "LIVE" : "TEST";
    this.emailVerificationGate?.assertCanCreateLiveApiKeyOrMcpGrant(actorUser, mode);

    const orgCtx = await this.organizationsService.getOrganizationContext(
      dto.organizationId,
      userId,
    );
    const wsCtx = await this.workspacesService.resolveWorkspaceContext(
      dto.organizationId,
      dto.workspaceId,
      userId,
      orgCtx.role.key,
      orgCtx.permissions,
    );

    const allowedPermissions = new Set<string>(wsCtx.permissions);
    const unauthorizedScopes = requestedScopes.filter(
      (scope) => !allowedPermissions.has(API_KEY_SCOPE_TO_PERMISSION[scope]),
    );
    if (unauthorizedScopes.length > 0) {
      throw new ForbiddenException(
        `Your workspace role lacks permission to grant scope(s): ${unauthorizedScopes.join(", ")}.`,
      );
    }

    if (this.billingService) {
      await this.billingService.assertEntitlement(dto.organizationId, "mcp");
    }

    const rawCode = `mcp_code_${randomBytes(24).toString("hex")}`;
    const codeHash = hashMcpToken(rawCode);

    await this.mcpOAuthRepository.createAuthorizationCode({
      codeHash,
      clientId: client.clientId,
      userId,
      organizationId: dto.organizationId,
      workspaceId: dto.workspaceId,
      mode,
      scopes: requestedScopes,
      redirectUri: dto.redirectUri,
      codeChallenge: dto.codeChallenge,
      codeChallengeMethod: "S256",
      resource: dto.resource?.trim() || null,
      expiresAt: new Date(Date.now() + AUTH_CODE_TTL_MS),
    });

    redirectUrl.searchParams.set("code", rawCode);
    if (dto.state) {
      redirectUrl.searchParams.set("state", dto.state);
    }

    return { redirectTo: redirectUrl.toString() };
  }

  private resolveClientCredentials(
    dto: { client_id?: string; client_secret?: string },
    authorizationHeader?: string,
  ): { clientId: string; clientSecret?: string; usedBasicAuth: boolean } {
    const basic = extractBasicAuthCredentials(authorizationHeader);
    const bodyClientId = dto.client_id?.trim() || undefined;
    const bodyClientSecret = dto.client_secret?.trim() || undefined;

    if (basic && bodyClientId && basic.clientId !== bodyClientId) {
      throw new McpOAuthProtocolException(
        "invalid_request",
        "Conflicting client_id in Authorization header and request body.",
        HttpStatus.BAD_REQUEST,
      );
    }

    const clientId = basic?.clientId ?? bodyClientId ?? "";
    if (!clientId) {
      throw new McpOAuthProtocolException(
        "invalid_client",
        "client_id is required.",
        HttpStatus.UNAUTHORIZED,
        'Basic realm="credify-oauth"',
      );
    }

    return {
      clientId,
      clientSecret: basic ? basic.clientSecret : bodyClientSecret,
      usedBasicAuth: Boolean(basic),
    };
  }

  private assertClientAuthentication(
    client: McpOAuthClientAuthRecord,
    providedSecret: string | undefined,
    usedBasicAuth: boolean,
  ): void {
    const authMethod = client.tokenEndpointAuthMethod as McpTokenEndpointAuthMethod;
    if (authMethod === "none") {
      return;
    }

    if (authMethod === "client_secret_basic" && !usedBasicAuth) {
      throw new McpOAuthProtocolException(
        "invalid_client",
        "Client requires HTTP Basic authentication.",
        HttpStatus.UNAUTHORIZED,
        'Basic realm="credify-oauth"',
      );
    }

    if (!providedSecret || !client.clientSecretHash) {
      throw new McpOAuthProtocolException(
        "invalid_client",
        "Missing or invalid client credentials.",
        HttpStatus.UNAUTHORIZED,
        usedBasicAuth || authMethod === "client_secret_basic"
          ? 'Basic realm="credify-oauth"'
          : undefined,
      );
    }

    const providedHash = hashMcpToken(providedSecret);
    if (!timingSafeStringEqual(providedHash, client.clientSecretHash)) {
      throw new McpOAuthProtocolException(
        "invalid_client",
        "Invalid client credentials.",
        HttpStatus.UNAUTHORIZED,
        usedBasicAuth || authMethod === "client_secret_basic"
          ? 'Basic realm="credify-oauth"'
          : undefined,
      );
    }
  }

  async exchangeToken(
    dto: OAuthTokenRequestDto,
    authorizationHeader?: string,
  ): Promise<OAuthTokenResponse> {
    if (dto.grant_type === "authorization_code") {
      return this.exchangeAuthorizationCode(dto, authorizationHeader);
    }
    if (dto.grant_type === "refresh_token") {
      return this.exchangeRefreshToken(dto, authorizationHeader);
    }
    throw new McpOAuthProtocolException(
      "unsupported_grant_type",
      `Grant type "${dto.grant_type}" is not supported.`,
      HttpStatus.BAD_REQUEST,
    );
  }

  private async exchangeAuthorizationCode(
    dto: OAuthTokenRequestDto,
    authorizationHeader?: string,
  ): Promise<OAuthTokenResponse> {
    const { clientId, clientSecret, usedBasicAuth } = this.resolveClientCredentials(
      dto,
      authorizationHeader,
    );

    const client = await this.mcpOAuthRepository.findActiveClientForAuthByClientId(clientId);
    if (!client) {
      throw new McpOAuthProtocolException(
        "invalid_client",
        "Unknown or revoked OAuth client.",
        HttpStatus.UNAUTHORIZED,
        usedBasicAuth ? 'Basic realm="credify-oauth"' : undefined,
      );
    }
    this.assertClientAuthentication(client, clientSecret, usedBasicAuth);

    const rawCode = dto.code?.trim() ?? "";
    const redirectUri = dto.redirect_uri?.trim() ?? "";
    const codeVerifier = dto.code_verifier?.trim() ?? "";

    if (!rawCode || !redirectUri || !codeVerifier) {
      throw new McpOAuthProtocolException(
        "invalid_request",
        "code, redirect_uri, and code_verifier are required for authorization_code grant.",
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!PKCE_VERIFIER_REGEX.test(codeVerifier)) {
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Invalid PKCE code_verifier format.",
        HttpStatus.BAD_REQUEST,
      );
    }

    const codeHash = hashMcpToken(rawCode);
    const code = await this.mcpOAuthRepository.findAuthorizationCodeByHash(codeHash);
    if (!code) {
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Invalid or expired authorization code.",
        HttpStatus.BAD_REQUEST,
      );
    }

    // RFC 6749 §4.1.2 / §10.5 — deterministic targeted replay revocation via tokenFamilyId
    if (code.usedAt !== null) {
      if (code.tokenFamilyId) {
        await this.mcpOAuthRepository.revokeFamily(code.tokenFamilyId);
        await this.mcpSessionService.revokePrincipalSessions(`oauth:${code.tokenFamilyId}`);
      }
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Authorization code has already been used.",
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    if (code.expiresAt.getTime() <= now.getTime()) {
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Authorization code has expired.",
        HttpStatus.BAD_REQUEST,
      );
    }

    if (code.clientId !== client.clientId || code.redirectUri !== redirectUri) {
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Authorization code does not match client_id or redirect_uri.",
        HttpStatus.BAD_REQUEST,
      );
    }

    const computedChallenge = computeS256Challenge(codeVerifier);
    if (!timingSafeStringEqual(computedChallenge, code.codeChallenge)) {
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "PKCE code_verifier verification failed.",
        HttpStatus.BAD_REQUEST,
      );
    }

    const activeUser =
      typeof this.userRepository.findAuthStateById === "function"
        ? await this.userRepository.findAuthStateById(code.userId)
        : await this.userRepository.findPublicById(code.userId);
    if (!activeUser) {
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Authorizing user is no longer active.",
        HttpStatus.BAD_REQUEST,
      );
    }
    if (
      "suspendedAt" in activeUser &&
      activeUser.suspendedAt !== null &&
      activeUser.suspendedAt !== undefined
    ) {
      throw new McpOAuthProtocolException(
        "access_denied",
        "User account has been suspended.",
        HttpStatus.FORBIDDEN,
      );
    }

    let grantedScopes: ApiKeyScope[];
    try {
      const orgCtx = await this.organizationsService.getOrganizationContext(
        code.organizationId,
        code.userId,
      );
      const wsCtx = await this.workspacesService.resolveWorkspaceContext(
        code.organizationId,
        code.workspaceId,
        code.userId,
        orgCtx.role.key,
        orgCtx.permissions,
      );
      const permSet = new Set<string>(wsCtx.permissions);
      grantedScopes = (code.scopes as ApiKeyScope[]).filter((s) =>
        permSet.has(API_KEY_SCOPE_TO_PERMISSION[s]),
      );
    } catch (err) {
      if (isSuspensionForbiddenException(err)) {
        throw new McpOAuthProtocolException(
          "access_denied",
          "Organization has been suspended.",
          HttpStatus.FORBIDDEN,
        );
      }
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Authorizing user no longer has access to the granted workspace.",
        HttpStatus.BAD_REQUEST,
      );
    }

    if (grantedScopes.length === 0) {
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Authorizing user no longer holds any permitted scopes in this workspace.",
        HttpStatus.BAD_REQUEST,
      );
    }

    if (this.billingService) {
      const entitlements = await this.billingService.getEffectiveEntitlements(code.organizationId);
      if (!entitlements.mcp) {
        throw new McpOAuthProtocolException(
          "access_denied",
          "MCP Server access is not included on this organization's current plan.",
          HttpStatus.PAYMENT_REQUIRED,
        );
      }
    }

    const familyId = randomUUID();
    const { rawAccess, rawRefresh, accessPrefix, accessHash, refreshHash } = this.generateTokenPair(
      code.mode as ApiKeyModeValue,
    );

    const claimed = await this.prisma.$transaction(async (tx) => {
      const updated = await this.mcpOAuthRepository.claimAuthorizationCode(
        code.id,
        now,
        familyId,
        tx,
      );
      if (updated === 0) {
        return false;
      }

      await this.mcpOAuthRepository.createToken(
        {
          familyId,
          clientId: client.clientId,
          userId: code.userId,
          organizationId: code.organizationId,
          workspaceId: code.workspaceId,
          mode: code.mode,
          scopes: grantedScopes,
          accessTokenPrefix: accessPrefix,
          accessTokenHash: accessHash,
          refreshTokenHash: refreshHash,
          accessExpiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000),
          refreshExpiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
        },
        tx,
      );
      return true;
    });

    if (!claimed) {
      const latest = await this.mcpOAuthRepository.findAuthorizationCodeByHash(codeHash);
      if (latest?.tokenFamilyId) {
        await this.mcpOAuthRepository.revokeFamily(latest.tokenFamilyId);
        await this.mcpSessionService.revokePrincipalSessions(`oauth:${latest.tokenFamilyId}`);
      }
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Authorization code has already been used.",
        HttpStatus.BAD_REQUEST,
      );
    }

    return {
      access_token: rawAccess,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: rawRefresh,
      scope: grantedScopes.join(" "),
    };
  }

  private async exchangeRefreshToken(
    dto: OAuthTokenRequestDto,
    authorizationHeader?: string,
  ): Promise<OAuthTokenResponse> {
    const { clientId, clientSecret, usedBasicAuth } = this.resolveClientCredentials(
      dto,
      authorizationHeader,
    );

    const client = await this.mcpOAuthRepository.findActiveClientForAuthByClientId(clientId);
    if (!client) {
      throw new McpOAuthProtocolException(
        "invalid_client",
        "Unknown or revoked OAuth client.",
        HttpStatus.UNAUTHORIZED,
        usedBasicAuth ? 'Basic realm="credify-oauth"' : undefined,
      );
    }
    this.assertClientAuthentication(client, clientSecret, usedBasicAuth);

    const rawRefreshToken = dto.refresh_token?.trim() ?? "";
    if (!rawRefreshToken) {
      throw new McpOAuthProtocolException(
        "invalid_request",
        "refresh_token is required.",
        HttpStatus.BAD_REQUEST,
      );
    }

    const token = await this.mcpOAuthRepository.findTokenByRefreshHash(
      hashMcpToken(rawRefreshToken),
    );
    if (!token || token.clientId !== client.clientId) {
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Invalid refresh token.",
        HttpStatus.BAD_REQUEST,
      );
    }

    // Refresh token reuse detection — immediately revoke entire family
    if (token.replacedByTokenId !== null) {
      await this.mcpOAuthRepository.revokeFamily(token.familyId);
      await this.mcpSessionService.revokePrincipalSessions(`oauth:${token.familyId}`);
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Refresh token reuse detected; token family has been revoked.",
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    if (token.revokedAt !== null || token.refreshExpiresAt.getTime() <= now.getTime()) {
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Refresh token is expired or revoked.",
        HttpStatus.BAD_REQUEST,
      );
    }

    const activeUser =
      typeof this.userRepository.findAuthStateById === "function"
        ? await this.userRepository.findAuthStateById(token.userId)
        : await this.userRepository.findPublicById(token.userId);
    if (!activeUser) {
      await this.mcpOAuthRepository.revokeFamily(token.familyId);
      await this.mcpSessionService.revokePrincipalSessions(`oauth:${token.familyId}`);
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "User account is no longer active.",
        HttpStatus.BAD_REQUEST,
      );
    }
    if (
      "suspendedAt" in activeUser &&
      activeUser.suspendedAt !== null &&
      activeUser.suspendedAt !== undefined
    ) {
      await this.mcpOAuthRepository.revokeFamily(token.familyId);
      await this.mcpSessionService.revokePrincipalSessions(`oauth:${token.familyId}`);
      throw new McpOAuthProtocolException(
        "access_denied",
        "User account has been suspended.",
        HttpStatus.FORBIDDEN,
      );
    }

    let effectiveScopes: ApiKeyScope[];
    try {
      const orgCtx = await this.organizationsService.getOrganizationContext(
        token.organizationId,
        token.userId,
      );
      const wsCtx = await this.workspacesService.resolveWorkspaceContext(
        token.organizationId,
        token.workspaceId,
        token.userId,
        orgCtx.role.key,
        orgCtx.permissions,
      );
      const permSet = new Set<string>(wsCtx.permissions);
      effectiveScopes = (token.scopes as ApiKeyScope[]).filter((s) =>
        permSet.has(API_KEY_SCOPE_TO_PERMISSION[s]),
      );

      if (dto.scope && dto.scope.trim()) {
        const narrowed = validateStrictScopeString(dto.scope);
        const tokenScopeSet = new Set<ApiKeyScope>(effectiveScopes);
        for (const s of narrowed) {
          if (!tokenScopeSet.has(s)) {
            throw new McpOAuthProtocolException(
              "invalid_scope",
              `Requested scope "${s}" exceeds original grant.`,
              HttpStatus.BAD_REQUEST,
            );
          }
        }
        effectiveScopes = narrowed;
      }
    } catch (err) {
      if (err instanceof McpOAuthProtocolException) {
        throw err;
      }
      await this.mcpOAuthRepository.revokeFamily(token.familyId);
      await this.mcpSessionService.revokePrincipalSessions(`oauth:${token.familyId}`);
      if (isSuspensionForbiddenException(err)) {
        throw new McpOAuthProtocolException(
          "access_denied",
          "Organization has been suspended.",
          HttpStatus.FORBIDDEN,
        );
      }
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "User no longer has access to the granted workspace.",
        HttpStatus.BAD_REQUEST,
      );
    }

    if (effectiveScopes.length === 0) {
      await this.mcpOAuthRepository.revokeFamily(token.familyId);
      await this.mcpSessionService.revokePrincipalSessions(`oauth:${token.familyId}`);
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "User no longer holds any permitted scopes in this workspace.",
        HttpStatus.BAD_REQUEST,
      );
    }

    if (this.billingService) {
      const entitlements = await this.billingService.getEffectiveEntitlements(token.organizationId);
      if (!entitlements.mcp) {
        throw new McpOAuthProtocolException(
          "access_denied",
          "MCP Server access is not included on this organization's current plan.",
          HttpStatus.PAYMENT_REQUIRED,
        );
      }
    }

    const newTokenId = generatePrefixedId("mot");
    const { rawAccess, rawRefresh, accessPrefix, accessHash, refreshHash } = this.generateTokenPair(
      token.mode as ApiKeyModeValue,
    );

    const rotated = await this.prisma.$transaction(async (tx) => {
      const replaced = await this.mcpOAuthRepository.markTokenReplaced(token.id, newTokenId, tx);
      if (replaced === 0) {
        return false;
      }

      await this.mcpOAuthRepository.createToken(
        {
          id: newTokenId,
          familyId: token.familyId,
          clientId: token.clientId,
          userId: token.userId,
          organizationId: token.organizationId,
          workspaceId: token.workspaceId,
          mode: token.mode,
          scopes: effectiveScopes,
          accessTokenPrefix: accessPrefix,
          accessTokenHash: accessHash,
          refreshTokenHash: refreshHash,
          accessExpiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000),
          refreshExpiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
        },
        tx,
      );
      return true;
    });

    if (!rotated) {
      await this.mcpOAuthRepository.revokeFamily(token.familyId);
      await this.mcpSessionService.revokePrincipalSessions(`oauth:${token.familyId}`);
      throw new McpOAuthProtocolException(
        "invalid_grant",
        "Refresh token has already been rotated.",
        HttpStatus.BAD_REQUEST,
      );
    }

    return {
      access_token: rawAccess,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: rawRefresh,
      scope: effectiveScopes.join(" "),
    };
  }

  async revokeToken(
    dto: OAuthRevokeRequestDto,
    authorizationHeader?: string,
  ): Promise<Record<string, never>> {
    const { clientId, clientSecret, usedBasicAuth } = this.resolveClientCredentials(
      dto,
      authorizationHeader,
    );

    const client = await this.mcpOAuthRepository.findActiveClientForAuthByClientId(clientId);
    if (!client) {
      throw new McpOAuthProtocolException(
        "invalid_client",
        "Unknown or revoked OAuth client.",
        HttpStatus.UNAUTHORIZED,
        usedBasicAuth ? 'Basic realm="credify-oauth"' : undefined,
      );
    }
    this.assertClientAuthentication(client, clientSecret, usedBasicAuth);

    const tokenHash = hashMcpToken(dto.token.trim());
    const matched =
      (await this.mcpOAuthRepository.findTokenByRefreshHash(tokenHash)) ??
      (await this.mcpOAuthRepository.findTokenByAccessHash(tokenHash));

    if (matched && matched.clientId === client.clientId) {
      await this.mcpOAuthRepository.revokeFamily(matched.familyId);
      await this.mcpSessionService.revokePrincipalSessions(`oauth:${matched.familyId}`);
    }

    return {};
  }

  async authenticateAccessToken(rawToken: string): Promise<AuthenticatedMcpPrincipal> {
    if (!isMcpOAuthAccessToken(rawToken)) {
      throw new UnauthorizedException("Invalid MCP OAuth access token format.");
    }

    const token = await this.mcpOAuthRepository.findTokenByAccessHash(hashMcpToken(rawToken));
    const now = new Date();
    if (
      !token ||
      token.revokedAt !== null ||
      token.replacedByTokenId !== null ||
      token.accessExpiresAt.getTime() <= now.getTime()
    ) {
      throw new UnauthorizedException("MCP OAuth access token is invalid, expired, or revoked.");
    }

    const [client, user] = await Promise.all([
      this.mcpOAuthRepository.findActiveClientPublicByClientId(token.clientId),
      typeof this.userRepository.findAuthStateById === "function"
        ? this.userRepository.findAuthStateById(token.userId)
        : this.userRepository.findPublicById(token.userId),
    ]);
    if (!client || !user) {
      throw new UnauthorizedException("MCP OAuth client or authorizing user is no longer active.");
    }
    if ("suspendedAt" in user && user.suspendedAt !== null && user.suspendedAt !== undefined) {
      throw createUserSuspendedException();
    }

    let orgContext: OrganizationContext;
    let workspaceContext: WorkspaceContext;
    try {
      orgContext = await this.organizationsService.getOrganizationContext(
        token.organizationId,
        token.userId,
      );
      workspaceContext = await this.workspacesService.resolveWorkspaceContext(
        token.organizationId,
        token.workspaceId,
        token.userId,
        orgContext.role.key,
        orgContext.permissions,
      );
    } catch (err) {
      if (isSuspensionForbiddenException(err)) {
        throw err;
      }
      throw new UnauthorizedException(
        "Authorizing user no longer has access to the bound workspace.",
      );
    }

    // Intersect granted OAuth scopes with live workspace RBAC permissions so role downgrades apply immediately!
    const livePerms = new Set<string>(workspaceContext.permissions);
    const effectiveScopes = (token.scopes as ApiKeyScope[]).filter((s) =>
      livePerms.has(API_KEY_SCOPE_TO_PERMISSION[s]),
    );
    if (effectiveScopes.length === 0) {
      throw new UnauthorizedException(
        "Authorizing user no longer holds any permitted scopes in this workspace.",
      );
    }

    const effectivePermissions: Permission[] = Array.from(
      new Set(effectiveScopes.map((s) => API_KEY_SCOPE_TO_PERMISSION[s])),
    );

    await this.mcpOAuthRepository.touchTokenLastUsed(token.id);

    return {
      authType: "oauth",
      principalKey: `oauth:${token.familyId}`,
      mode: token.mode as ApiKeyModeValue,
      scopes: effectiveScopes,
      orgContext,
      workspaceContext: {
        ...workspaceContext,
        permissions: effectivePermissions,
      },
      userId: token.userId,
      apiKeyId: null,
      oauthFamilyId: token.familyId,
      oauthClientId: token.clientId,
    };
  }

  async listConnectedGrants(
    organizationId: string,
    workspaceId: string,
  ): Promise<{ items: McpConnectedGrantDto[] }> {
    const rows = await this.mcpOAuthRepository.listActiveHeadGrantsInWorkspace(
      organizationId,
      workspaceId,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        familyId: row.familyId,
        clientId: row.clientId,
        clientName: row.client.clientName,
        clientUri: row.client.clientUri,
        organizationId: row.organizationId,
        workspaceId: row.workspaceId,
        userId: row.userId,
        userEmail: row.user.email,
        mode: row.mode as ApiKeyModeValue,
        scopes: row.scopes as ApiKeyScope[],
        accessTokenPrefix: row.accessTokenPrefix,
        lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
        accessExpiresAt: row.accessExpiresAt.toISOString(),
        refreshExpiresAt: row.refreshExpiresAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  async revokeGrantFamily(
    organizationId: string,
    workspaceId: string,
    familyId: string,
  ): Promise<{ revoked: true }> {
    await this.mcpOAuthRepository.revokeFamilyInWorkspace(organizationId, workspaceId, familyId);
    await this.mcpSessionService.revokePrincipalSessions(`oauth:${familyId}`);
    return { revoked: true };
  }

  private generateTokenPair(mode: ApiKeyModeValue): {
    rawAccess: string;
    rawRefresh: string;
    accessPrefix: string;
    accessHash: string;
    refreshHash: string;
  } {
    const prefixBase = mode === "TEST" ? "cred_mcp_test_" : "cred_mcp_live_";
    const rawAccess = `${prefixBase}${randomBytes(24).toString("hex")}`;
    const rawRefresh = `cred_mcpr_${randomBytes(24).toString("hex")}`;
    return {
      rawAccess,
      rawRefresh,
      accessPrefix: rawAccess.slice(0, prefixBase.length + 4),
      accessHash: hashMcpToken(rawAccess),
      refreshHash: hashMcpToken(rawRefresh),
    };
  }
}
