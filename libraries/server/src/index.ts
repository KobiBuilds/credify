export const SERVER_VERSION = "0.1.0";

export { PrismaService } from "./database/prisma.service.js";
export { DatabaseModule } from "./database/database.module.js";
export { ServerModule } from "./server.module.js";

// RBAC
export {
  SYSTEM_ROLE_KEYS,
  SYSTEM_ROLES,
  isOrgAdminRole,
  isSystemRoleKey,
  type Permission,
  type SystemRoleDefinition,
  type SystemRoleKey,
} from "./domains/rbac/rbac.constants.js";
export { RolesService } from "./domains/rbac/roles.service.js";

// Repositories & Projections
export {
  RoleRepository,
  ROLE_PUBLIC_SELECT,
  type RoleRecord,
} from "./database/repositories/role.repository.js";
export {
  UserRepository,
  USER_PUBLIC_SELECT,
  type PublicUser,
  type AuthUserCredentials,
} from "./database/repositories/user.repository.js";
export {
  OAuthIdentityRepository,
  type OAuthIdentityWithUser,
} from "./database/repositories/oauth-identity.repository.js";
export {
  RefreshTokenRepository,
  REFRESH_TOKEN_SAFE_SELECT,
  type RefreshTokenRecord,
} from "./database/repositories/refresh-token.repository.js";
export {
  PasswordResetTokenRepository,
  PASSWORD_RESET_TOKEN_SAFE_SELECT,
  type PasswordResetTokenRecord,
} from "./database/repositories/password-reset-token.repository.js";
export {
  OrganizationRepository,
  ORGANIZATION_PUBLIC_SELECT,
  type OrganizationRecord,
  type UserOrganizationSummary,
} from "./database/repositories/organization.repository.js";
export {
  OrgMemberRepository,
  type OrgMemberWithRole,
  type OrgMemberWithUserAndRole,
  type OrgMembershipContextRecord,
} from "./database/repositories/org-member.repository.js";
export {
  OrgInviteRepository,
  ORG_INVITE_PUBLIC_SELECT,
  type PublicOrgInvite,
  type OrgInviteWithOrganization,
} from "./database/repositories/org-invite.repository.js";
export {
  WorkspaceRepository,
  WORKSPACE_PUBLIC_SELECT,
  type WorkspaceRecord,
  type WorkspaceWithOptionalMemberRole,
} from "./database/repositories/workspace.repository.js";
export {
  WorkspaceMemberRepository,
  type WorkspaceMemberRecord,
  type WorkspaceMemberWithUser,
} from "./database/repositories/workspace-member.repository.js";

// Pluggable Auth Providers & Mailer Port
export type {
  AuthProvider,
  AuthProviderId,
  ExternalUserProfile,
  OAuthAuthorizationRequest,
  OAuthCallbackParams,
  PublicAuthProviderInfo,
} from "./providers/auth/auth-provider.interface.js";
export { LocalScryptProvider } from "./providers/auth/local-scrypt.provider.js";
export { GoogleOidcProvider } from "./providers/auth/google-oidc.provider.js";
export { GitHubOAuthProvider } from "./providers/auth/github-oauth.provider.js";
export { GenericOidcProvider } from "./providers/auth/generic-oidc.provider.js";
export { AuthProviderManager } from "./providers/auth/auth-provider.manager.js";
export {
  AUTH_MAILER_PORT,
  type AuthMailerPort,
  type OrgInviteEmailInput,
  type PasswordResetEmailInput,
} from "./providers/mail/auth-mailer.port.js";
export { ConsoleAuthMailer } from "./providers/mail/console-auth.mailer.js";

// Auth, Org, Workspace Services & Crypto
export {
  normalizeEmail,
  generateOpaqueToken,
  hashOpaqueToken,
  generatePkceVerifier,
  computePkceChallenge,
  sanitizeReturnTo,
  encryptOAuthTx,
  decryptOAuthTx,
  type OAuthTransactionPayload,
} from "./domains/auth/auth.crypto.js";
export {
  JwtTokenService,
  ACCESS_TOKEN_TTL_SECONDS,
  type AccessTokenPayload,
} from "./domains/auth/jwt.service.js";
export {
  RateLimiterService,
  type RateLimitResult,
} from "./domains/auth/rate-limiter.service.js";
export {
  AuthService,
  REFRESH_TOKEN_TTL_MS,
  type AuthMeResponse,
  type AuthSessionResult,
  type SessionClientMeta,
} from "./domains/auth/auth.service.js";
export {
  OrganizationsService,
  type OrganizationContext,
} from "./domains/organizations/organizations.service.js";
export {
  OrgInvitesService,
  type InspectOrgInviteResult,
  type AcceptOrgInviteResult,
} from "./domains/organizations/org-invites.service.js";
export {
  WorkspacesService,
  type VisibleWorkspaceSummary,
  type WorkspaceContext,
  type WorkspaceMemberSummary,
} from "./domains/workspaces/workspaces.service.js";

// DTOs
export { RegisterDto } from "./dtos/auth/register.dto.js";
export { LoginDto } from "./dtos/auth/login.dto.js";
export { RefreshTokenDto } from "./dtos/auth/refresh.dto.js";
export { ForgotPasswordDto } from "./dtos/auth/forgot-password.dto.js";
export { ResetPasswordDto } from "./dtos/auth/reset-password.dto.js";
export { OAuthStartQueryDto } from "./dtos/auth/oauth-start-query.dto.js";
export { CreateOrganizationDto, SLUG_REGEX } from "./dtos/organizations/create-org.dto.js";
export { UpdateOrganizationDto } from "./dtos/organizations/update-org.dto.js";
export { UpdateOrgMemberRoleDto } from "./dtos/organizations/update-org-member.dto.js";
export { CreateOrgInviteDto } from "./dtos/organizations/create-org-invite.dto.js";
export { InviteTokenDto } from "./dtos/organizations/invite-token.dto.js";
export { CreateWorkspaceDto } from "./dtos/workspaces/create-workspace.dto.js";
export { UpdateWorkspaceDto } from "./dtos/workspaces/update-workspace.dto.js";
export { AddWorkspaceMemberDto } from "./dtos/workspaces/add-workspace-member.dto.js";
