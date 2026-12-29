import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import {
  AVATAR_FILENAME_REGEX,
  MAX_AVATAR_UPLOAD_BYTES,
  summarizeUserAgent,
  type AccountSecurityResponseDto,
  type AllowedAvatarMimeType,
  type ChangePasswordResponseDto,
  type RevokeOtherSessionsResponseDto,
  type RevokeSessionResponseDto,
} from "@credify/helpers";
import { PrismaService } from "../../database/prisma.service.js";
import { UserRepository, type PublicUser } from "../../database/repositories/user.repository.js";
import { OAuthIdentityRepository } from "../../database/repositories/oauth-identity.repository.js";
import { RefreshTokenRepository } from "../../database/repositories/refresh-token.repository.js";
import { PasswordResetTokenRepository } from "../../database/repositories/password-reset-token.repository.js";
import { EmailVerificationTokenRepository } from "../../database/repositories/email-verification-token.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { OrgMemberRepository } from "../../database/repositories/org-member.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import { WorkspaceMemberRepository } from "../../database/repositories/workspace-member.repository.js";
import { AuthProviderManager } from "../../providers/auth/auth-provider.manager.js";
import type { PublicAuthProviderInfo } from "../../providers/auth/auth-provider.interface.js";
import {
  CAPTCHA_VERIFIER_PORT,
  assertCaptchaVerified,
  type CaptchaVerifierPort,
} from "../../providers/auth/captcha-verifier.port.js";
import { AUTH_MAILER_PORT, type AuthMailerPort } from "../../providers/mail/auth-mailer.port.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { OrgInvitesService } from "../organizations/org-invites.service.js";
import { WorkspacesService } from "../workspaces/workspaces.service.js";
import { BillingService } from "../billing/billing.service.js";
import { createUserSuspendedException } from "../billing/suspension.exceptions.js";
import { RolesService } from "../rbac/roles.service.js";
import { RuntimeFlagsService } from "../runtime/runtime-flags.service.js";
import { JwtTokenService } from "./jwt.service.js";
import {
  decryptOAuthTx,
  encryptOAuthTx,
  generateOpaqueToken,
  generatePkceVerifier,
  hashOpaqueToken,
  normalizeEmail,
  sanitizeReturnTo,
} from "./auth.crypto.js";
import type { RegisterDto } from "../../dtos/auth/register.dto.js";
import type { LoginDto } from "../../dtos/auth/login.dto.js";
import type { ForgotPasswordDto } from "../../dtos/auth/forgot-password.dto.js";
import type { ResetPasswordDto } from "../../dtos/auth/reset-password.dto.js";
import type { VerifyEmailDto } from "../../dtos/auth/verify-email.dto.js";
import type { OAuthStartQueryDto } from "../../dtos/auth/oauth-start-query.dto.js";
import type { UpdateProfileDto } from "../../dtos/auth/update-profile.dto.js";
import type { UploadAvatarDto } from "../../dtos/auth/upload-avatar.dto.js";
import type { ChangePasswordDto } from "../../dtos/auth/change-password.dto.js";

export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
const EMAIL_VERIFICATION_TTL_HOURS = 24;
const EMAIL_VERIFICATION_TTL_MS = EMAIL_VERIFICATION_TTL_HOURS * 60 * 60 * 1000;

export interface SessionClientMeta {
  userAgent?: string;
  ipAddress?: string;
}

export interface AuthSessionResult {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
  organizationId?: string;
}

export interface PublicUserWithPasswordState extends PublicUser {
  hasPassword: boolean;
}

export interface AuthMeResponse {
  user: PublicUserWithPasswordState;
  organizations: Array<{
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
    role: string;
    workspaces: Array<{
      id: string;
      name: string;
      slug: string;
      isDefault: boolean;
      role: string;
    }>;
  }>;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userRepository: UserRepository,
    private readonly oauthIdentityRepository: OAuthIdentityRepository,
    private readonly refreshTokenRepository: RefreshTokenRepository,
    private readonly passwordResetTokenRepository: PasswordResetTokenRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly orgMemberRepository: OrgMemberRepository,
    private readonly workspaceRepository: WorkspaceRepository,
    private readonly workspaceMemberRepository: WorkspaceMemberRepository,
    private readonly authProviderManager: AuthProviderManager,
    private readonly jwtTokenService: JwtTokenService,
    private readonly orgInvitesService: OrgInvitesService,
    private readonly workspacesService: WorkspacesService,
    private readonly rolesService: RolesService,
    private readonly billingService: BillingService,
    @Inject(AUTH_MAILER_PORT) private readonly authMailer: AuthMailerPort,
    @Optional() private readonly runtimeFlagsService?: RuntimeFlagsService,
    @Optional()
    private readonly emailVerificationTokenRepository?: EmailVerificationTokenRepository,
    @Optional()
    @Inject(CAPTCHA_VERIFIER_PORT)
    private readonly captchaVerifier?: CaptchaVerifierPort,
    @Optional() private readonly storageService?: StorageService,
  ) {}

  async getProvidersInfo(): Promise<{
    registrationEnabled: boolean;
    providers: PublicAuthProviderInfo[];
  }> {
    const envDisabled = this.isRegistrationDisabled();
    const flagEnabled = this.runtimeFlagsService
      ? await this.runtimeFlagsService.isEnabled("public_registration_enabled")
      : true;
    return {
      registrationEnabled: !envDisabled && flagEnabled,
      providers: this.authProviderManager.listEnabledProviders(),
    };
  }

  async register(dto: RegisterDto, meta: SessionClientMeta = {}): Promise<AuthSessionResult> {
    await assertCaptchaVerified(this.captchaVerifier, dto.captchaToken, meta.ipAddress);

    const email = normalizeEmail(dto.email);

    if (dto.inviteToken) {
      await this.orgInvitesService.validatePendingInviteForEmail(dto.inviteToken, email);
    } else if (this.isRegistrationDisabled()) {
      const activeUserCount = await this.userRepository.countActiveUsers();
      if (activeUserCount >= 1) {
        throw new ForbiddenException(
          "Registration is disabled. A valid organization invite is required.",
        );
      }
    } else if (
      this.runtimeFlagsService &&
      !(await this.runtimeFlagsService.isEnabled("public_registration_enabled"))
    ) {
      const activeUserCount = await this.userRepository.countActiveUsers();
      if (activeUserCount >= 1) {
        throw new ServiceUnavailableException({
          statusCode: 503,
          code: "FEATURE_DISABLED",
          flag: "public_registration_enabled",
          message: 'Feature "public_registration_enabled" is temporarily disabled.',
        });
      }
    }

    const existing = await this.userRepository.findPublicByEmail(email);
    if (existing) {
      throw new ConflictException("An account with this email address already exists.");
    }

    const passwordHash = await this.authProviderManager
      .getLocalProvider()
      .hashPassword(dto.password);

    const user = await this.userRepository.createUser({
      email,
      name: dto.name.trim(),
      passwordHash,
    });

    let organizationId: string | undefined;
    if (dto.inviteToken) {
      const accepted = await this.orgInvitesService.acceptInvite(dto.inviteToken, user);
      organizationId = accepted.organizationId;
    }

    // Best-effort 24h email verification token & dispatch (never fails registration if mail lags; F036 §4.3)
    await this.dispatchEmailVerificationBestEffort(user);

    const session = await this.issueNewSession(user, meta);
    return {
      ...session,
      ...(organizationId ? { organizationId } : {}),
    };
  }

  async login(dto: LoginDto, meta: SessionClientMeta = {}): Promise<AuthSessionResult> {
    const email = normalizeEmail(dto.email);
    const credentials = await this.userRepository.findAuthCredentialsByEmail(email);

    if (!credentials || credentials.deletedAt !== null || !credentials.passwordHash) {
      throw new UnauthorizedException("Invalid email or password.");
    }

    const valid = await this.authProviderManager
      .getLocalProvider()
      .verifyPassword(dto.password, credentials.passwordHash);

    if (!valid) {
      throw new UnauthorizedException("Invalid email or password.");
    }

    if (credentials.suspendedAt !== null && credentials.suspendedAt !== undefined) {
      throw createUserSuspendedException();
    }

    const publicUser: PublicUser = {
      id: credentials.id,
      email: credentials.email,
      name: credentials.name,
      avatarUrl: credentials.avatarUrl,
      emailVerifiedAt: credentials.emailVerifiedAt,
      createdAt: credentials.createdAt,
      updatedAt: credentials.updatedAt,
    };

    return this.issueNewSession(publicUser, meta);
  }

  async refresh(
    rawRefreshToken: string | undefined,
    meta: SessionClientMeta = {},
  ): Promise<AuthSessionResult> {
    if (!rawRefreshToken) {
      throw new UnauthorizedException("Missing refresh token.");
    }

    const tokenHash = hashOpaqueToken(rawRefreshToken);
    const stored = await this.refreshTokenRepository.findByTokenHash(tokenHash);
    if (!stored) {
      throw new UnauthorizedException("Invalid refresh token.");
    }

    // Token reuse / replay detection: revoke entire family immediately
    if (stored.revokedAt !== null || stored.replacedByTokenId !== null) {
      await this.refreshTokenRepository.revokeFamily(stored.familyId);
      throw new UnauthorizedException("Refresh token reuse detected. Session family revoked.");
    }

    if (stored.expiresAt.getTime() <= Date.now()) {
      await this.refreshTokenRepository.revokeFamily(stored.familyId);
      throw new UnauthorizedException("Refresh token has expired.");
    }

    const userRecord =
      typeof this.userRepository.findAuthStateById === "function"
        ? await this.userRepository.findAuthStateById(stored.userId)
        : await this.userRepository.findPublicById(stored.userId);
    if (!userRecord) {
      await this.refreshTokenRepository.revokeFamily(stored.familyId);
      throw new UnauthorizedException("User account is no longer active.");
    }
    if (
      "suspendedAt" in userRecord &&
      userRecord.suspendedAt !== null &&
      userRecord.suspendedAt !== undefined
    ) {
      await this.refreshTokenRepository.revokeFamily(stored.familyId);
      throw createUserSuspendedException();
    }
    const user: PublicUser = {
      id: userRecord.id,
      email: userRecord.email,
      name: userRecord.name,
      avatarUrl: userRecord.avatarUrl,
      emailVerifiedAt: userRecord.emailVerifiedAt,
      createdAt: userRecord.createdAt,
      updatedAt: userRecord.updatedAt,
    };

    const newRawRefreshToken = generateOpaqueToken(32);
    const newTokenHash = hashOpaqueToken(newRawRefreshToken);
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);

    const rotated = await this.refreshTokenRepository.rotateToken({
      previousTokenId: stored.id,
      userId: user.id,
      familyId: stored.familyId,
      newTokenHash,
      expiresAt,
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    if (!rotated) {
      // Concurrent refresh race lost: revoke entire session family outside the transaction
      await this.refreshTokenRepository.revokeFamily(stored.familyId);
      throw new UnauthorizedException("Refresh token reuse detected. Session family revoked.");
    }

    const accessToken = await this.jwtTokenService.signAccessToken({
      id: user.id,
      email: user.email,
    });

    return {
      user,
      accessToken,
      refreshToken: newRawRefreshToken,
    };
  }

  async logout(rawRefreshToken: string | undefined): Promise<{ loggedOut: true }> {
    if (rawRefreshToken) {
      const tokenHash = hashOpaqueToken(rawRefreshToken);
      const stored = await this.refreshTokenRepository.findByTokenHash(tokenHash);
      if (stored) {
        await this.refreshTokenRepository.revokeFamily(stored.familyId);
      }
    }
    return { loggedOut: true };
  }

  async getMe(userId: string): Promise<AuthMeResponse> {
    const user = await this.userRepository.findPublicById(userId);
    if (!user) {
      throw new UnauthorizedException("Authenticated user not found.");
    }

    const [hasPassword, orgSummaries] = await Promise.all([
      typeof this.userRepository.hasPasswordById === "function"
        ? this.userRepository.hasPasswordById(userId)
        : Promise.resolve(true),
      this.organizationRepository.listActiveForUser(userId),
    ]);

    const organizations = await Promise.all(
      orgSummaries.map(async ({ organization, role }) => {
        const workspaces = await this.workspacesService.listWorkspaces(
          organization.id,
          userId,
          role.key,
          role.permissions,
        );
        return {
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          logoUrl: organization.logoUrl,
          role: role.key,
          workspaces: workspaces.map((ws) => ({
            id: ws.id,
            name: ws.name,
            slug: ws.slug,
            isDefault: ws.isDefault,
            role: ws.role,
          })),
        };
      }),
    );

    return { user: { ...user, hasPassword }, organizations };
  }

  async startOAuth(
    providerId: string,
    query: OAuthStartQueryDto,
  ): Promise<{ authorizationUrl: string; encryptedTx: string }> {
    const provider = this.authProviderManager.getOAuthProvider(providerId);
    const state = generateOpaqueToken(24);
    const codeVerifier = generatePkceVerifier();
    const nonce = generateOpaqueToken(24);
    const redirectUri = this.buildOAuthCallbackUri(provider.id);

    const authorizationUrl = await provider.createAuthorizationUrl({
      state,
      codeVerifier,
      nonce,
      redirectUri,
    });

    const jwtSecret = this.getRequiredJwtSecret();
    const encryptedTx = encryptOAuthTx(
      {
        provider: provider.id,
        state,
        codeVerifier,
        nonce,
        ...(query.inviteToken ? { inviteToken: query.inviteToken } : {}),
        returnTo: sanitizeReturnTo(query.returnTo),
      },
      jwtSecret,
    );

    return { authorizationUrl, encryptedTx };
  }

  async completeOAuthCallback(
    providerId: string,
    callbackUrl: URL,
    encryptedTx: string | undefined,
    meta: SessionClientMeta = {},
  ): Promise<AuthSessionResult & { redirectUrl: string }> {
    const provider = this.authProviderManager.getOAuthProvider(providerId);

    if (!encryptedTx) {
      throw new UnauthorizedException("Missing OAuth transaction cookie.");
    }

    let tx;
    try {
      tx = decryptOAuthTx(encryptedTx, this.getRequiredJwtSecret());
    } catch {
      throw new UnauthorizedException("Invalid or expired OAuth transaction state.");
    }

    if (tx.provider !== provider.id) {
      throw new UnauthorizedException("OAuth provider mismatch.");
    }

    const redirectUri = this.buildOAuthCallbackUri(provider.id);
    const profile = await provider.exchangeCallback({
      callbackUrl,
      expectedState: tx.state,
      codeVerifier: tx.codeVerifier,
      expectedNonce: tx.nonce,
      redirectUri,
    });

    const normalizedEmail = normalizeEmail(profile.email);
    let user: PublicUser;

    // 1. Existing OAuthIdentity
    const existingIdentity = await this.oauthIdentityRepository.findByProviderAccount(
      profile.provider,
      profile.providerAccountId,
    );

    if (existingIdentity) {
      if (existingIdentity.user.deletedAt !== null) {
        throw new UnauthorizedException("This user account has been deactivated.");
      }
      if (
        existingIdentity.user.suspendedAt !== null &&
        existingIdentity.user.suspendedAt !== undefined
      ) {
        throw createUserSuspendedException();
      }
      const {
        deletedAt: _deletedAt,
        suspendedAt: _suspendedAt,
        ...publicUser
      } = existingIdentity.user;
      user = publicUser;
    } else {
      // 2. Existing active User by normalized email (soft-deleted users can re-register cleanly)
      const existingUserRecord =
        typeof this.userRepository.findAuthStateByEmail === "function"
          ? await this.userRepository.findAuthStateByEmail(normalizedEmail)
          : await this.userRepository.findPublicByEmail(normalizedEmail);
      if (existingUserRecord) {
        if (
          "suspendedAt" in existingUserRecord &&
          existingUserRecord.suspendedAt !== null &&
          existingUserRecord.suspendedAt !== undefined
        ) {
          throw createUserSuspendedException();
        }
        const existingUser: PublicUser = {
          id: existingUserRecord.id,
          email: existingUserRecord.email,
          name: existingUserRecord.name,
          avatarUrl: existingUserRecord.avatarUrl,
          emailVerifiedAt: existingUserRecord.emailVerifiedAt,
          createdAt: existingUserRecord.createdAt,
          updatedAt: existingUserRecord.updatedAt,
        };
        if (profile.emailVerified !== true) {
          throw new ConflictException(
            "Cannot automatically link an unverified external email to an existing account.",
          );
        }
        if (existingUser.emailVerifiedAt === null) {
          throw new ConflictException(
            "An unverified account with this email already exists. Sign in with your password or reset your password via email to verify ownership before linking SSO.",
          );
        }

        await this.oauthIdentityRepository.create({
          userId: existingUser.id,
          provider: profile.provider,
          providerAccountId: profile.providerAccountId,
          email: normalizedEmail,
          displayName: profile.name,
          avatarUrl: profile.avatarUrl ?? null,
        });

        user = existingUser;
      } else {
        if (profile.emailVerified !== true) {
          throw new ConflictException(
            "Your identity provider did not return a verified email address. Verify your email with your provider before signing in.",
          );
        }

        // 3. New User creation — enforce DISABLE_REGISTRATION matrix without provider-name branches
        if (tx.inviteToken) {
          await this.orgInvitesService.validatePendingInviteForEmail(
            tx.inviteToken,
            normalizedEmail,
          );
        } else if (this.isRegistrationDisabled() && !provider.supportsJitProvisioning) {
          const activeUserCount = await this.userRepository.countActiveUsers();
          if (activeUserCount >= 1) {
            throw new ForbiddenException(
              "Registration is disabled. A valid organization invite is required.",
            );
          }
        } else if (
          !provider.supportsJitProvisioning &&
          this.runtimeFlagsService &&
          !(await this.runtimeFlagsService.isEnabled("public_registration_enabled"))
        ) {
          const activeUserCount = await this.userRepository.countActiveUsers();
          if (activeUserCount >= 1) {
            throw new ServiceUnavailableException({
              statusCode: 503,
              code: "FEATURE_DISABLED",
              flag: "public_registration_enabled",
              message: 'Feature "public_registration_enabled" is temporarily disabled.',
            });
          }
        }

        user = await this.userRepository.createUser({
          email: normalizedEmail,
          name: profile.name.trim() || normalizedEmail.split("@")[0],
          passwordHash: null,
          avatarUrl: profile.avatarUrl ?? null,
          emailVerifiedAt: new Date(),
        });

        await this.oauthIdentityRepository.create({
          userId: user.id,
          provider: profile.provider,
          providerAccountId: profile.providerAccountId,
          email: normalizedEmail,
          displayName: profile.name,
          avatarUrl: profile.avatarUrl ?? null,
        });
      }
    }

    if (tx.inviteToken) {
      await this.orgInvitesService.acceptInvite(tx.inviteToken, user);
    } else if (provider.supportsJitProvisioning) {
      await this.applyJitOrganizationJoin(user.id);
    }

    const session = await this.issueNewSession(user, meta);
    const frontendUrl = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");
    const redirectUrl = `${frontendUrl}${sanitizeReturnTo(tx.returnTo)}`;

    return {
      ...session,
      redirectUrl,
    };
  }

  async forgotPassword(dto: ForgotPasswordDto, clientIp?: string): Promise<{ accepted: true }> {
    await assertCaptchaVerified(this.captchaVerifier, dto.captchaToken, clientIp);

    const email = normalizeEmail(dto.email);
    const user =
      typeof this.userRepository.findAuthStateByEmail === "function"
        ? await this.userRepository.findAuthStateByEmail(email)
        : await this.userRepository.findPublicByEmail(email);

    if (
      user &&
      "suspendedAt" in user &&
      user.suspendedAt !== null &&
      user.suspendedAt !== undefined
    ) {
      throw createUserSuspendedException();
    }

    if (user) {
      const rawToken = generateOpaqueToken(32);
      const tokenHash = hashOpaqueToken(rawToken);
      const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);

      await this.passwordResetTokenRepository.create({
        userId: user.id,
        tokenHash,
        expiresAt,
      });

      const frontendUrl = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");
      const resetUrl = `${frontendUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

      await this.authMailer.sendPasswordResetEmail({
        to: user.email,
        recipientName: user.name,
        resetUrl,
        expiresAt,
      });
    }

    return { accepted: true };
  }

  async verifyEmail(dto: VerifyEmailDto): Promise<{ verified: true }> {
    if (!this.emailVerificationTokenRepository) {
      throw new BadRequestException({
        code: "INVALID_EMAIL_VERIFICATION_TOKEN",
        message: "Email verification token is invalid, expired, or already used.",
      });
    }

    const tokenHash = hashOpaqueToken(dto.token.trim());
    const tokenRecord = await this.emailVerificationTokenRepository.findByTokenHash(tokenHash);
    if (
      !tokenRecord ||
      tokenRecord.usedAt !== null ||
      tokenRecord.expiresAt.getTime() <= Date.now()
    ) {
      throw new BadRequestException({
        code: "INVALID_EMAIL_VERIFICATION_TOKEN",
        message: "Email verification token is invalid, expired, or already used.",
      });
    }

    const outcome = await this.emailVerificationTokenRepository.consumeAndVerifyEmail({
      tokenId: tokenRecord.id,
      userId: tokenRecord.userId,
      email: tokenRecord.email,
    });

    if (outcome === "suspended") {
      throw createUserSuspendedException();
    }
    if (outcome !== "verified") {
      throw new BadRequestException({
        code: "INVALID_EMAIL_VERIFICATION_TOKEN",
        message: "Email verification token is invalid, expired, or already used.",
      });
    }

    return { verified: true };
  }

  async resendVerificationEmail(
    userId: string,
  ): Promise<{ sent: true; alreadyVerified?: boolean }> {
    const userRecord =
      typeof this.userRepository.findAuthStateById === "function"
        ? await this.userRepository.findAuthStateById(userId)
        : await this.userRepository.findPublicById(userId);
    if (!userRecord) {
      throw new UnauthorizedException("Authenticated user not found.");
    }
    if (
      "suspendedAt" in userRecord &&
      userRecord.suspendedAt !== null &&
      userRecord.suspendedAt !== undefined
    ) {
      throw createUserSuspendedException();
    }
    if (userRecord.emailVerifiedAt !== null) {
      return { sent: true, alreadyVerified: true };
    }

    if (this.emailVerificationTokenRepository) {
      await this.emailVerificationTokenRepository.invalidateUnusedForUser(userRecord.id);
      const rawToken = generateOpaqueToken(32);
      const tokenHash = hashOpaqueToken(rawToken);
      const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS);

      await this.emailVerificationTokenRepository.create({
        userId: userRecord.id,
        email: userRecord.email,
        tokenHash,
        expiresAt,
      });

      const frontendUrl = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");
      const verifyUrl = `${frontendUrl}/verify-email?token=${encodeURIComponent(rawToken)}`;

      if (typeof this.authMailer.sendEmailVerificationEmail === "function") {
        await this.authMailer.sendEmailVerificationEmail({
          to: userRecord.email,
          name: userRecord.name,
          verifyUrl,
          expiresInHours: EMAIL_VERIFICATION_TTL_HOURS,
        });
      }
    }

    return { sent: true };
  }

  private async dispatchEmailVerificationBestEffort(
    user: Pick<PublicUser, "id" | "email" | "name">,
  ): Promise<void> {
    if (!this.emailVerificationTokenRepository) {
      return;
    }

    try {
      const rawToken = generateOpaqueToken(32);
      const tokenHash = hashOpaqueToken(rawToken);
      const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS);

      await this.emailVerificationTokenRepository.create({
        userId: user.id,
        email: user.email,
        tokenHash,
        expiresAt,
      });

      const frontendUrl = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");
      const verifyUrl = `${frontendUrl}/verify-email?token=${encodeURIComponent(rawToken)}`;

      if (typeof this.authMailer.sendEmailVerificationEmail === "function") {
        await this.authMailer.sendEmailVerificationEmail({
          to: user.email,
          name: user.name,
          verifyUrl,
          expiresInHours: EMAIL_VERIFICATION_TTL_HOURS,
        });
      }
    } catch {
      // Best-effort: never fail signup if outbound verification email lags (F036 §4.3)
    }
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ reset: true }> {
    const tokenHash = hashOpaqueToken(dto.token);
    const tokenRecord = await this.passwordResetTokenRepository.findByTokenHash(tokenHash);

    if (
      !tokenRecord ||
      tokenRecord.usedAt !== null ||
      tokenRecord.expiresAt.getTime() <= Date.now()
    ) {
      throw new BadRequestException("Password reset token is invalid, expired, or already used.");
    }

    const activeUser =
      typeof this.userRepository.findAuthStateById === "function"
        ? await this.userRepository.findAuthStateById(tokenRecord.userId)
        : await this.userRepository.findPublicById(tokenRecord.userId);
    if (!activeUser) {
      throw new BadRequestException("Password reset token is invalid.");
    }
    if (
      "suspendedAt" in activeUser &&
      activeUser.suspendedAt !== null &&
      activeUser.suspendedAt !== undefined
    ) {
      throw createUserSuspendedException();
    }

    const newPasswordHash = await this.authProviderManager
      .getLocalProvider()
      .hashPassword(dto.newPassword);

    const consumed = await this.passwordResetTokenRepository.consumeAndResetPassword({
      tokenId: tokenRecord.id,
      userId: activeUser.id,
      newPasswordHash,
    });

    if (!consumed) {
      throw new BadRequestException("Password reset token is invalid, expired, or already used.");
    }

    return { reset: true };
  }

  private async applyJitOrganizationJoin(userId: string): Promise<void> {
    const configuredSlug = process.env.GENERIC_OIDC_DEFAULT_ORG_SLUG?.trim();
    if (configuredSlug === "none") {
      return;
    }

    const targetOrg = configuredSlug
      ? await this.organizationRepository.findActiveBySlug(configuredSlug)
      : await this.organizationRepository.findSoleActive();

    if (!targetOrg) {
      return;
    }

    const existingMembership = await this.orgMemberRepository.findMembership(targetOrg.id, userId);
    if (existingMembership) {
      return;
    }

    if (typeof this.billingService.assertEntitlement === "function") {
      await this.billingService.assertEntitlement(targetOrg.id, "sso");
    }

    const configuredRole = process.env.GENERIC_OIDC_DEFAULT_ROLE?.trim();
    const roleKey = configuredRole === "VIEWER" ? "VIEWER" : "MEMBER";
    const role = await this.rolesService.getRequiredRoleByKey(roleKey);

    await this.prisma.$transaction(async (tx) => {
      const existingInTx = await this.orgMemberRepository.findMembership(targetOrg.id, userId, tx);
      if (existingInTx) {
        return;
      }

      await this.billingService.assertMemberQuotaTx(tx, targetOrg.id);

      await this.orgMemberRepository.create(
        {
          organizationId: targetOrg.id,
          userId,
          roleId: role.id,
        },
        tx,
      );

      const defaultWorkspace = await this.workspaceRepository.findDefaultInOrg(targetOrg.id, tx);
      if (defaultWorkspace) {
        await this.workspaceMemberRepository.upsertMember(
          {
            workspaceId: defaultWorkspace.id,
            userId,
            roleId: null,
          },
          tx,
        );
      }
    });
  }

  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
  ): Promise<{ user: PublicUserWithPasswordState }> {
    await this.assertActiveNonSuspendedUser(userId);
    const trimmedName = dto.name.trim();
    if (trimmedName.length < 1 || trimmedName.length > 120) {
      throw new BadRequestException("Name must be between 1 and 120 non-whitespace characters.");
    }

    const updated = await this.userRepository.updateProfile(userId, { name: trimmedName });
    const hasPassword = await this.userRepository.hasPasswordById(userId);
    return { user: { ...updated, hasPassword } };
  }

  async uploadAvatar(
    userId: string,
    dto: UploadAvatarDto,
  ): Promise<{ user: PublicUserWithPasswordState }> {
    if (!this.storageService) {
      throw new BadRequestException("Storage service is not configured.");
    }

    const existing = await this.assertActiveNonSuspendedUser(userId);
    const { body, ext, contentType } = this.decodeValidatedAvatarPayload(dto);
    const fileName = `${randomUUID()}.${ext}`;
    const storageKey = `public/avatars/${userId}/${fileName}`;

    await this.storageService.upload({
      key: storageKey,
      body,
      contentType,
      cacheControl: "public, max-age=31536000, immutable",
    });

    const apiBase = (process.env.API_BASE_URL ?? "http://localhost:4000/api").replace(/\/+$/, "");
    const avatarUrl = `${apiBase}/public/avatars/${encodeURIComponent(userId)}/${encodeURIComponent(fileName)}`;

    let updated: PublicUser;
    try {
      updated = await this.userRepository.updateProfile(userId, { avatarUrl });
    } catch (err) {
      await this.deleteManagedAvatarBestEffort(storageKey);
      throw err;
    }

    const priorKey = this.extractManagedAvatarStorageKey(userId, existing.avatarUrl);
    if (priorKey && priorKey !== storageKey) {
      await this.deleteManagedAvatarBestEffort(priorKey);
    }

    const hasPassword = await this.userRepository.hasPasswordById(userId);
    return { user: { ...updated, hasPassword } };
  }

  async removeAvatar(userId: string): Promise<{ user: PublicUserWithPasswordState }> {
    const existing = await this.assertActiveNonSuspendedUser(userId);
    const updated = await this.userRepository.updateProfile(userId, { avatarUrl: null });

    const priorKey = this.extractManagedAvatarStorageKey(userId, existing.avatarUrl);
    if (priorKey) {
      await this.deleteManagedAvatarBestEffort(priorKey);
    }

    const hasPassword = await this.userRepository.hasPasswordById(userId);
    return { user: { ...updated, hasPassword } };
  }

  async getPublicAvatar(
    userId: string,
    fileName: string,
  ): Promise<{ body: Buffer; contentType: AllowedAvatarMimeType }> {
    if (!AVATAR_FILENAME_REGEX.test(fileName) || !this.storageService) {
      throw new NotFoundException("Avatar not found.");
    }

    const normalizedFileName = fileName.toLowerCase();
    const storageKey = `public/avatars/${userId}/${normalizedFileName}`;
    let objectData: { body: Buffer };
    try {
      objectData = await this.storageService.get(storageKey);
    } catch {
      throw new NotFoundException("Avatar not found.");
    }

    const contentType: AllowedAvatarMimeType = normalizedFileName.endsWith(".png")
      ? "image/png"
      : normalizedFileName.endsWith(".webp")
        ? "image/webp"
        : "image/jpeg";

    return { body: objectData.body, contentType };
  }

  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
    currentRawRefreshToken?: string,
  ): Promise<ChangePasswordResponseDto> {
    const credentials = await this.userRepository.findAuthCredentialsById(userId);
    if (!credentials || credentials.deletedAt !== null) {
      throw new UnauthorizedException("Authenticated user not found.");
    }
    if (credentials.suspendedAt !== null && credentials.suspendedAt !== undefined) {
      throw createUserSuspendedException();
    }

    const localProvider = this.authProviderManager.getLocalProvider();
    const action: "changed" | "set" = credentials.passwordHash !== null ? "changed" : "set";

    if (action === "changed") {
      if (!dto.currentPassword || dto.currentPassword.length === 0) {
        throw new BadRequestException({
          code: "CURRENT_PASSWORD_REQUIRED",
          message: "Current password is required to change your password.",
        });
      }
      const valid = await localProvider.verifyPassword(
        dto.currentPassword,
        credentials.passwordHash!,
      );
      if (!valid) {
        throw new UnauthorizedException({
          code: "INVALID_CURRENT_PASSWORD",
          message: "Current password is incorrect.",
        });
      }
      if (dto.newPassword === dto.currentPassword) {
        throw new BadRequestException({
          code: "PASSWORD_UNCHANGED",
          message: "New password must be different from your current password.",
        });
      }
    }

    // Hash password outside any database transaction (CPU-bound scrypt).
    const newPasswordHash = await localProvider.hashPassword(dto.newPassword);
    const now = new Date();
    const currentFamilyId = await this.resolveCurrentSessionFamilyId(
      userId,
      currentRawRefreshToken,
      now,
    );

    const revokedOtherSessions = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash: newPasswordHash },
        select: { id: true },
      });

      const revoked = await tx.refreshToken.updateMany({
        where: {
          userId,
          revokedAt: null,
          expiresAt: { gt: now },
          ...(currentFamilyId ? { familyId: { not: currentFamilyId } } : {}),
        },
        data: { revokedAt: now },
      });

      await tx.passwordResetToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: now },
      });

      return revoked.count;
    });

    const frontendUrl = (process.env.FRONTEND_URL ?? "http://localhost:3000").replace(/\/+$/, "");
    const forgotPasswordUrl = `${frontendUrl}/forgot-password`;
    try {
      if (typeof this.authMailer.sendPasswordChangedEmail === "function") {
        await this.authMailer.sendPasswordChangedEmail({
          to: credentials.email,
          recipientName: credentials.name,
          action,
          forgotPasswordUrl,
          occurredAt: now,
        });
      }
    } catch {
      // Best-effort transactional alert: never roll back or fail a completed password update.
    }

    return {
      updated: true,
      action,
      revokedOtherSessions,
    };
  }

  async getAccountSecurity(
    userId: string,
    currentRawRefreshToken?: string,
  ): Promise<AccountSecurityResponseDto> {
    const user = await this.assertActiveNonSuspendedUser(userId);
    const now = new Date();
    const [hasPassword, currentFamilyId, oauthRows, activeTokens] = await Promise.all([
      this.userRepository.hasPasswordById(userId),
      this.resolveCurrentSessionFamilyId(userId, currentRawRefreshToken, now),
      this.oauthIdentityRepository.listPublicByUserId(userId),
      this.refreshTokenRepository.listActiveByUserId(userId, now, 100),
    ]);

    const sessions = activeTokens
      .map((token) => ({
        id: token.id,
        isCurrent: currentFamilyId !== null && token.familyId === currentFamilyId,
        userAgent: token.userAgent,
        deviceSummary: summarizeUserAgent(token.userAgent),
        ipAddress: token.ipAddress,
        createdAt: token.createdAt.toISOString(),
        expiresAt: token.expiresAt.toISOString(),
      }))
      .sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) {
          return a.isCurrent ? -1 : 1;
        }
        return b.createdAt.localeCompare(a.createdAt);
      });

    return {
      hasPassword,
      emailVerifiedAt: user.emailVerifiedAt ? user.emailVerifiedAt.toISOString() : null,
      oauthIdentities: oauthRows.map((row) => ({
        id: row.id,
        provider: row.provider,
        email: row.email,
        displayName: row.displayName,
        avatarUrl: row.avatarUrl,
        createdAt: row.createdAt.toISOString(),
      })),
      sessions,
    };
  }

  async revokeSession(
    userId: string,
    sessionId: string,
    currentRawRefreshToken?: string,
  ): Promise<RevokeSessionResponseDto> {
    await this.assertActiveNonSuspendedUser(userId);
    const now = new Date();
    const [currentFamilyId, target] = await Promise.all([
      this.resolveCurrentSessionFamilyId(userId, currentRawRefreshToken, now),
      this.refreshTokenRepository.findActiveByIdForUser(userId, sessionId, now),
    ]);

    if (!target) {
      throw new NotFoundException("Session not found.");
    }
    if (currentFamilyId !== null && target.familyId === currentFamilyId) {
      throw new BadRequestException({
        code: "CANNOT_REVOKE_CURRENT_SESSION",
        message: "Use Sign out to end your current session.",
      });
    }

    await this.refreshTokenRepository.revokeFamilyForUser(userId, target.familyId, now);
    return { revoked: true };
  }

  async revokeOtherSessions(
    userId: string,
    currentRawRefreshToken?: string,
  ): Promise<RevokeOtherSessionsResponseDto> {
    await this.assertActiveNonSuspendedUser(userId);
    const now = new Date();
    const currentFamilyId = await this.resolveCurrentSessionFamilyId(
      userId,
      currentRawRefreshToken,
      now,
    );
    if (!currentFamilyId) {
      throw new BadRequestException({
        code: "CURRENT_SESSION_REQUIRED",
        message: "An active browser session cookie is required to sign out other devices.",
      });
    }

    const revokedCount = await this.refreshTokenRepository.revokeAllExceptFamilyForUser(
      userId,
      currentFamilyId,
      now,
    );
    return { revokedCount };
  }

  async softDeleteUser(userId: string): Promise<boolean> {
    return this.userRepository.softDeleteUser(userId, new Date());
  }

  private async assertActiveNonSuspendedUser(userId: string): Promise<PublicUser> {
    const userRecord =
      typeof this.userRepository.findAuthStateById === "function"
        ? await this.userRepository.findAuthStateById(userId)
        : await this.userRepository.findPublicById(userId);
    if (!userRecord) {
      throw new UnauthorizedException("Authenticated user not found.");
    }
    if (
      "suspendedAt" in userRecord &&
      userRecord.suspendedAt !== null &&
      userRecord.suspendedAt !== undefined
    ) {
      throw createUserSuspendedException();
    }
    return {
      id: userRecord.id,
      email: userRecord.email,
      name: userRecord.name,
      avatarUrl: userRecord.avatarUrl,
      emailVerifiedAt: userRecord.emailVerifiedAt,
      createdAt: userRecord.createdAt,
      updatedAt: userRecord.updatedAt,
    };
  }

  private async resolveCurrentSessionFamilyId(
    userId: string,
    rawRefreshToken: string | undefined,
    now: Date,
  ): Promise<string | null> {
    if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
      return null;
    }
    const tokenHash = hashOpaqueToken(rawRefreshToken);
    const stored = await this.refreshTokenRepository.findByTokenHash(tokenHash);
    if (
      !stored ||
      stored.userId !== userId ||
      stored.revokedAt !== null ||
      stored.replacedByTokenId !== null ||
      stored.expiresAt.getTime() <= now.getTime()
    ) {
      return null;
    }
    return stored.familyId;
  }

  private decodeValidatedAvatarPayload(dto: UploadAvatarDto): {
    body: Buffer;
    ext: "png" | "jpg" | "webp";
    contentType: AllowedAvatarMimeType;
  } {
    const stripped = dto.imageBase64
      .trim()
      .replace(/^data:image\/(png|jpeg|webp);base64,/i, "")
      .replace(/\s+/g, "");

    if (!stripped || stripped.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)) {
      throw new BadRequestException({
        code: "INVALID_AVATAR_FORMAT",
        message: "Avatar payload must be a valid base64-encoded PNG, JPEG, or WebP image.",
      });
    }

    const body = Buffer.from(stripped, "base64");
    if (body.length === 0) {
      throw new BadRequestException({
        code: "INVALID_AVATAR_FORMAT",
        message: "Avatar image must not be empty.",
      });
    }
    if (body.length > MAX_AVATAR_UPLOAD_BYTES) {
      throw new BadRequestException({
        code: "AVATAR_TOO_LARGE",
        message: "Avatar image must be 2 MB or smaller.",
      });
    }

    if (dto.mimeType === "image/png") {
      const isPng =
        body.length >= 8 &&
        body[0] === 0x89 &&
        body[1] === 0x50 &&
        body[2] === 0x4e &&
        body[3] === 0x47 &&
        body[4] === 0x0d &&
        body[5] === 0x0a &&
        body[6] === 0x1a &&
        body[7] === 0x0a;
      if (!isPng) {
        throw new BadRequestException({
          code: "INVALID_AVATAR_FORMAT",
          message: "Uploaded bytes do not match a valid PNG image.",
        });
      }
      return { body, ext: "png", contentType: "image/png" };
    }

    if (dto.mimeType === "image/jpeg") {
      const isJpeg = body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
      if (!isJpeg) {
        throw new BadRequestException({
          code: "INVALID_AVATAR_FORMAT",
          message: "Uploaded bytes do not match a valid JPEG image.",
        });
      }
      return { body, ext: "jpg", contentType: "image/jpeg" };
    }

    const isWebp =
      body.length >= 12 &&
      body.subarray(0, 4).toString("ascii") === "RIFF" &&
      body.subarray(8, 12).toString("ascii") === "WEBP";
    if (!isWebp) {
      throw new BadRequestException({
        code: "INVALID_AVATAR_FORMAT",
        message: "Uploaded bytes do not match a valid WebP image.",
      });
    }
    return { body, ext: "webp", contentType: "image/webp" };
  }

  private extractManagedAvatarStorageKey(userId: string, avatarUrl: string | null): string | null {
    if (!avatarUrl) {
      return null;
    }
    let pathname = avatarUrl;
    try {
      pathname = new URL(avatarUrl).pathname;
    } catch {
      // Allow relative paths
    }
    const prefix = `/public/avatars/${userId}/`;
    const idx = pathname.indexOf(prefix);
    if (idx === -1) {
      return null;
    }
    const fileName = pathname.slice(idx + prefix.length);
    if (!AVATAR_FILENAME_REGEX.test(fileName)) {
      return null;
    }
    return `public/avatars/${userId}/${fileName}`;
  }

  private async deleteManagedAvatarBestEffort(storageKey: string): Promise<void> {
    if (!this.storageService) {
      return;
    }
    try {
      await this.storageService.delete(storageKey);
    } catch {
      // Best-effort cleanup of replaced/rolled-back avatar objects
    }
  }

  private async issueNewSession(
    user: PublicUser,
    meta: SessionClientMeta,
  ): Promise<AuthSessionResult> {
    const rawRefreshToken = generateOpaqueToken(32);
    const tokenHash = hashOpaqueToken(rawRefreshToken);
    const familyId = randomUUID();
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);

    await this.refreshTokenRepository.create({
      userId: user.id,
      familyId,
      tokenHash,
      expiresAt,
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    const accessToken = await this.jwtTokenService.signAccessToken({
      id: user.id,
      email: user.email,
    });

    return {
      user,
      accessToken,
      refreshToken: rawRefreshToken,
    };
  }

  private isRegistrationDisabled(): boolean {
    return process.env.DISABLE_REGISTRATION?.trim() === "true";
  }

  private buildOAuthCallbackUri(providerId: string): string {
    const apiBase = (process.env.API_BASE_URL ?? "http://localhost:4000/api").replace(/\/+$/, "");
    return `${apiBase}/auth/oauth/${providerId}/callback`;
  }

  private getRequiredJwtSecret(): string {
    const secret = process.env.JWT_SECRET?.trim();
    if (!secret) {
      throw new Error("JWT_SECRET must be configured.");
    }
    return secret;
  }
}
