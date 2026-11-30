import type { ApiKeyModeValue, ApiKeyScope } from "./b2b.contracts.js";

export type McpTokenEndpointAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

export interface McpOAuthClientSummaryDto {
  clientId: string;
  clientName: string;
  clientUri: string | null;
  redirectUris: string[];
}

export interface McpAuthorizeWorkspaceTargetDto {
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  allowedScopes: ApiKeyScope[];
}

export interface McpAuthorizeOrgTargetDto {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  workspaces: McpAuthorizeWorkspaceTargetDto[];
}

export interface McpAuthorizeContextDto {
  client: McpOAuthClientSummaryDto;
  requestedScopes: ApiKeyScope[];
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  resource: string | null;
  eligibleTargets: McpAuthorizeOrgTargetDto[];
}

export interface McpConnectedGrantDto {
  id: string;
  familyId: string;
  clientId: string;
  clientName: string;
  clientUri: string | null;
  organizationId: string;
  workspaceId: string;
  userId: string;
  userEmail: string;
  mode: ApiKeyModeValue;
  scopes: ApiKeyScope[];
  accessTokenPrefix: string;
  lastUsedAt: string | null;
  accessExpiresAt: string;
  refreshExpiresAt: string;
  createdAt: string;
}

export interface McpOAuthProtectedResourceMetadataDto {
  resource: string;
  authorization_servers: string[];
  scopes_supported: ApiKeyScope[];
  bearer_methods_supported: ["header"];
}

export interface McpOAuthAuthorizationServerMetadataDto {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  revocation_endpoint: string;
  response_types_supported: ["code"];
  grant_types_supported: ["authorization_code", "refresh_token"];
  code_challenge_methods_supported: ["S256"];
  token_endpoint_auth_methods_supported: McpTokenEndpointAuthMethod[];
  scopes_supported: ApiKeyScope[];
}
