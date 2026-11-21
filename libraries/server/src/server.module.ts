import { Global, Module } from "@nestjs/common";
import { DatabaseModule } from "./database/database.module.js";
import { RoleRepository } from "./database/repositories/role.repository.js";
import { UserRepository } from "./database/repositories/user.repository.js";
import { OAuthIdentityRepository } from "./database/repositories/oauth-identity.repository.js";
import { RefreshTokenRepository } from "./database/repositories/refresh-token.repository.js";
import { PasswordResetTokenRepository } from "./database/repositories/password-reset-token.repository.js";
import { OrganizationRepository } from "./database/repositories/organization.repository.js";
import { OrgMemberRepository } from "./database/repositories/org-member.repository.js";
import { OrgInviteRepository } from "./database/repositories/org-invite.repository.js";
import { WorkspaceRepository } from "./database/repositories/workspace.repository.js";
import { WorkspaceMemberRepository } from "./database/repositories/workspace-member.repository.js";
import { LocalScryptProvider } from "./providers/auth/local-scrypt.provider.js";
import { GoogleOidcProvider } from "./providers/auth/google-oidc.provider.js";
import { GitHubOAuthProvider } from "./providers/auth/github-oauth.provider.js";
import { GenericOidcProvider } from "./providers/auth/generic-oidc.provider.js";
import { AuthProviderManager } from "./providers/auth/auth-provider.manager.js";
import { AUTH_MAILER_PORT } from "./providers/mail/auth-mailer.port.js";
import { ConsoleAuthMailer } from "./providers/mail/console-auth.mailer.js";
import { RolesService } from "./domains/rbac/roles.service.js";
import { JwtTokenService } from "./domains/auth/jwt.service.js";
import { RateLimiterService } from "./domains/auth/rate-limiter.service.js";
import { OrgInvitesService } from "./domains/organizations/org-invites.service.js";
import { OrganizationsService } from "./domains/organizations/organizations.service.js";
import { WorkspacesService } from "./domains/workspaces/workspaces.service.js";
import { AuthService } from "./domains/auth/auth.service.js";

const REPOSITORIES = [
  RoleRepository,
  UserRepository,
  OAuthIdentityRepository,
  RefreshTokenRepository,
  PasswordResetTokenRepository,
  OrganizationRepository,
  OrgMemberRepository,
  OrgInviteRepository,
  WorkspaceRepository,
  WorkspaceMemberRepository,
];

const PROVIDERS = [
  LocalScryptProvider,
  GoogleOidcProvider,
  GitHubOAuthProvider,
  GenericOidcProvider,
  AuthProviderManager,
  ConsoleAuthMailer,
  {
    provide: AUTH_MAILER_PORT,
    useExisting: ConsoleAuthMailer,
  },
];

const SERVICES = [
  RolesService,
  JwtTokenService,
  RateLimiterService,
  OrgInvitesService,
  OrganizationsService,
  WorkspacesService,
  AuthService,
];

@Global()
@Module({
  imports: [DatabaseModule],
  providers: [...REPOSITORIES, ...PROVIDERS, ...SERVICES],
  exports: [DatabaseModule, ...REPOSITORIES, ...PROVIDERS, ...SERVICES],
})
export class ServerModule {}
