import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { AuthService } from "./auth.service.js";
import { JwtTokenService } from "./jwt.service.js";
import { LocalScryptProvider } from "../../providers/auth/local-scrypt.provider.js";
import { AuthProviderManager } from "../../providers/auth/auth-provider.manager.js";
import type { AuthProvider } from "../../providers/auth/auth-provider.interface.js";
import type { AuthMailerPort } from "../../providers/mail/auth-mailer.port.js";
import { encryptOAuthTx, hashOpaqueToken } from "./auth.crypto.js";
import { SYSTEM_ROLES } from "../rbac/rbac.constants.js";

describe("AuthService", () => {
  const originalEnv = { ...process.env };
  const jwtSecret = randomBytes(32).toString("hex");

  const now = new Date();
  const baseUser = {
    id: "user-1",
    email: "alice@example.com",
    name: "Alice",
    avatarUrl: null as string | null,
    emailVerifiedAt: null as Date | null,
    createdAt: now,
    updatedAt: now,
  };

  let userRepo: {
    findPublicById: ReturnType<typeof vi.fn>;
    findPublicByEmail: ReturnType<typeof vi.fn>;
    findAuthCredentialsByEmail: ReturnType<typeof vi.fn>;
    findAuthCredentialsById: ReturnType<typeof vi.fn>;
    hasPasswordById: ReturnType<typeof vi.fn>;
    updateProfile: ReturnType<typeof vi.fn>;
    countActiveUsers: ReturnType<typeof vi.fn>;
    createUser: ReturnType<typeof vi.fn>;
    markEmailVerified: ReturnType<typeof vi.fn>;
    updatePasswordHash: ReturnType<typeof vi.fn>;
  };
  let oauthIdentityRepo: {
    findByProviderAccount: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    listPublicByUserId: ReturnType<typeof vi.fn>;
  };
  let refreshTokenRepo: {
    create: ReturnType<typeof vi.fn>;
    findByTokenHash: ReturnType<typeof vi.fn>;
    rotateToken: ReturnType<typeof vi.fn>;
    revokeFamily: ReturnType<typeof vi.fn>;
    revokeAllForUser: ReturnType<typeof vi.fn>;
    listActiveByUserId: ReturnType<typeof vi.fn>;
    findActiveByIdForUser: ReturnType<typeof vi.fn>;
    revokeFamilyForUser: ReturnType<typeof vi.fn>;
    revokeAllExceptFamilyForUser: ReturnType<typeof vi.fn>;
  };
  let passwordResetRepo: {
    create: ReturnType<typeof vi.fn>;
    findByTokenHash: ReturnType<typeof vi.fn>;
    consumeAndResetPassword: ReturnType<typeof vi.fn>;
  };
  let orgRepo: {
    listActiveForUser: ReturnType<typeof vi.fn>;
    findActiveBySlug: ReturnType<typeof vi.fn>;
    findSoleActive: ReturnType<typeof vi.fn>;
  };
  let orgMemberRepo: {
    findMembership: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  let workspaceRepo: {
    findDefaultInOrg: ReturnType<typeof vi.fn>;
  };
  let workspaceMemberRepo: {
    upsertMember: ReturnType<typeof vi.fn>;
  };
  let orgInvitesService: {
    validatePendingInviteForEmail: ReturnType<typeof vi.fn>;
    acceptInvite: ReturnType<typeof vi.fn>;
  };
  let workspacesService: {
    listWorkspaces: ReturnType<typeof vi.fn>;
  };
  let rolesService: {
    getRequiredRoleByKey: ReturnType<typeof vi.fn>;
  };
  let billingService: {
    assertMemberQuotaTx: ReturnType<typeof vi.fn>;
  };
  let storageServiceMock: {
    upload: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
  };
  let mailer: AuthMailerPort;
  let localProvider: LocalScryptProvider;
  let jwtService: JwtTokenService;
  let googleProviderMock: AuthProvider;
  let githubProviderMock: AuthProvider;
  let oidcProviderMock: AuthProvider;
  let service: AuthService;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      JWT_SECRET: jwtSecret,
      FRONTEND_URL: "http://localhost:3000",
      API_BASE_URL: "http://localhost:4000/api",
      DISABLE_REGISTRATION: "false",
    };

    userRepo = {
      findPublicById: vi.fn(),
      findPublicByEmail: vi.fn(),
      findAuthCredentialsByEmail: vi.fn(),
      findAuthCredentialsById: vi.fn(),
      hasPasswordById: vi.fn().mockResolvedValue(true),
      updateProfile: vi.fn(),
      countActiveUsers: vi.fn(),
      createUser: vi.fn(),
      markEmailVerified: vi.fn(),
      updatePasswordHash: vi.fn(),
    };
    oauthIdentityRepo = {
      findByProviderAccount: vi.fn(),
      create: vi.fn(),
      listPublicByUserId: vi.fn().mockResolvedValue([]),
    };
    refreshTokenRepo = {
      create: vi.fn(),
      findByTokenHash: vi.fn(),
      rotateToken: vi.fn(),
      revokeFamily: vi.fn(),
      revokeAllForUser: vi.fn(),
      listActiveByUserId: vi.fn().mockResolvedValue([]),
      findActiveByIdForUser: vi.fn(),
      revokeFamilyForUser: vi.fn().mockResolvedValue(1),
      revokeAllExceptFamilyForUser: vi.fn().mockResolvedValue(0),
    };
    passwordResetRepo = {
      create: vi.fn(),
      findByTokenHash: vi.fn(),
      consumeAndResetPassword: vi.fn().mockResolvedValue(true),
    };
    orgRepo = {
      listActiveForUser: vi.fn().mockResolvedValue([]),
      findActiveBySlug: vi.fn(),
      findSoleActive: vi.fn(),
    };
    orgMemberRepo = {
      findMembership: vi.fn(),
      create: vi.fn(),
    };
    workspaceRepo = {
      findDefaultInOrg: vi.fn(),
    };
    workspaceMemberRepo = {
      upsertMember: vi.fn(),
    };
    orgInvitesService = {
      validatePendingInviteForEmail: vi.fn(),
      acceptInvite: vi.fn(),
    };
    workspacesService = {
      listWorkspaces: vi.fn().mockResolvedValue([]),
    };
    rolesService = {
      getRequiredRoleByKey: vi.fn().mockImplementation((key: keyof typeof SYSTEM_ROLES) => ({
        id: `role-${key}`,
        key,
        displayName: SYSTEM_ROLES[key].displayName,
        description: SYSTEM_ROLES[key].description,
        permissions: [...SYSTEM_ROLES[key].permissions],
        isSystem: true,
      })),
    };
    mailer = {
      sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
      sendPasswordChangedEmail: vi.fn().mockResolvedValue(undefined),
      sendOrgInviteEmail: vi.fn().mockResolvedValue(undefined),
      sendEmailVerificationEmail: vi.fn().mockResolvedValue(undefined),
    };
    storageServiceMock = {
      upload: vi.fn().mockResolvedValue({ key: "public/avatars/usr/file.png", url: "", size: 16 }),
      get: vi.fn(),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    billingService = {
      assertMemberQuotaTx: vi.fn().mockResolvedValue(undefined),
    };

    localProvider = new LocalScryptProvider();
    jwtService = new JwtTokenService();

    googleProviderMock = {
      id: "google",
      displayName: "Google",
      kind: "oauth",
      supportsJitProvisioning: false,
      isEnabled: () => true,
      createAuthorizationUrl: vi.fn().mockResolvedValue("https://accounts.google.com/auth"),
      exchangeCallback: vi.fn(),
    };
    githubProviderMock = {
      id: "github",
      displayName: "GitHub",
      kind: "oauth",
      supportsJitProvisioning: false,
      isEnabled: () => true,
      createAuthorizationUrl: vi.fn().mockResolvedValue("https://github.com/login/oauth/authorize"),
      exchangeCallback: vi.fn(),
    };
    oidcProviderMock = {
      id: "generic-oidc",
      displayName: "SSO",
      kind: "oauth",
      supportsJitProvisioning: true,
      isEnabled: () => true,
      createAuthorizationUrl: vi.fn().mockResolvedValue("https://idp.example.com/authorize"),
      exchangeCallback: vi.fn(),
    };

    const manager = new AuthProviderManager(
      localProvider,
      googleProviderMock as never,
      githubProviderMock as never,
      oidcProviderMock as never,
    );

    service = new AuthService(
      prismaMock as never,
      userRepo as never,
      oauthIdentityRepo as never,
      refreshTokenRepo as never,
      passwordResetRepo as never,
      orgRepo as never,
      orgMemberRepo as never,
      workspaceRepo as never,
      workspaceMemberRepo as never,
      manager,
      jwtService,
      orgInvitesService as never,
      workspacesService as never,
      rolesService as never,
      billingService as never,
      mailer,
      undefined,
      undefined,
      undefined,
      storageServiceMock as never,
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("registers and logs in a user with scrypt + HS256 JWT without exposing passwordHash or tokenHash (AC-1)", async () => {
    userRepo.findPublicByEmail.mockResolvedValue(null);
    userRepo.createUser.mockResolvedValue(baseUser);
    refreshTokenRepo.create.mockResolvedValue({ id: "rt-1" });

    const reg = await service.register({
      email: "  Alice@Example.com ",
      password: "SuperSecurePassword123!",
      name: "Alice",
    });

    expect(userRepo.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "alice@example.com",
        passwordHash: expect.stringMatching(/^scrypt:v1:16384:8:1:/),
      }),
    );
    expect(reg.user).not.toHaveProperty("passwordHash");
    expect(reg).not.toHaveProperty("tokenHash");

    const verifiedJwt = await jwtService.verifyAccessToken(reg.accessToken);
    expect(verifiedJwt.sub).toBe("user-1");
    expect(verifiedJwt.type).toBe("access");

    const storedHash = userRepo.createUser.mock.calls[0][0].passwordHash as string;
    userRepo.findAuthCredentialsByEmail.mockResolvedValue({
      ...baseUser,
      passwordHash: storedHash,
      deletedAt: null,
    });

    const loggedIn = await service.login({
      email: "ALICE@example.com",
      password: "SuperSecurePassword123!",
    });
    expect(loggedIn.user).not.toHaveProperty("passwordHash");
    expect(loggedIn.accessToken).toBeTruthy();

    await expect(
      service.login({ email: "alice@example.com", password: "WrongPassword123!" }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it("rotates refresh tokens within the same family and revokes whole family on replay (AC-2)", async () => {
    const rawOld = "raw-refresh-token-1";
    const future = new Date(Date.now() + 3600_000);

    refreshTokenRepo.findByTokenHash.mockResolvedValueOnce({
      id: "rt-1",
      userId: "user-1",
      familyId: "fam-1",
      expiresAt: future,
      revokedAt: null,
      replacedByTokenId: null,
    });
    userRepo.findPublicById.mockResolvedValue(baseUser);
    refreshTokenRepo.rotateToken.mockResolvedValue({ id: "rt-2", familyId: "fam-1" });

    const rotated = await service.refresh(rawOld);
    expect(rotated.user.id).toBe("user-1");
    expect(rotated.refreshToken).not.toBe(rawOld);
    expect(refreshTokenRepo.rotateToken).toHaveBeenCalledWith(
      expect.objectContaining({
        previousTokenId: "rt-1",
        familyId: "fam-1",
      }),
    );

    // Replay the already rotated token
    refreshTokenRepo.findByTokenHash.mockResolvedValueOnce({
      id: "rt-1",
      userId: "user-1",
      familyId: "fam-1",
      expiresAt: future,
      revokedAt: new Date(),
      replacedByTokenId: "rt-2",
    });

    await expect(service.refresh(rawOld)).rejects.toThrow(UnauthorizedException);
    expect(refreshTokenRepo.revokeFamily).toHaveBeenCalledWith("fam-1");
  });

  it("enforces DISABLE_REGISTRATION=true bootstrap, invite bypass, and Generic OIDC JIT (AC-4)", async () => {
    process.env.DISABLE_REGISTRATION = "true";

    // Bootstrap (userCount === 0) allowed
    userRepo.countActiveUsers.mockResolvedValueOnce(0);
    userRepo.findPublicByEmail.mockResolvedValue(null);
    userRepo.createUser.mockResolvedValue(baseUser);
    refreshTokenRepo.create.mockResolvedValue({ id: "rt-1" });

    await expect(
      service.register({
        email: "alice@example.com",
        password: "Password1234!",
        name: "Alice",
      }),
    ).resolves.toMatchObject({ user: { id: "user-1" } });

    // Post-bootstrap (userCount >= 1) without invite rejected with 403
    userRepo.countActiveUsers.mockResolvedValueOnce(1);
    await expect(
      service.register({
        email: "bob@example.com",
        password: "Password1234!",
        name: "Bob",
      }),
    ).rejects.toThrow(ForbiddenException);

    // Post-bootstrap with valid invite allowed and redeems invite
    orgInvitesService.validatePendingInviteForEmail.mockResolvedValueOnce({ id: "inv-1" });
    userRepo.createUser.mockResolvedValueOnce({
      ...baseUser,
      id: "user-2",
      email: "bob@example.com",
    });
    orgInvitesService.acceptInvite.mockResolvedValueOnce({
      organizationId: "org-1",
      roleKey: "MEMBER",
    });

    const invitedReg = await service.register({
      email: "bob@example.com",
      password: "Password1234!",
      name: "Bob",
      inviteToken: "valid-invite-token",
    });
    expect(invitedReg.organizationId).toBe("org-1");

    // Generic OIDC JIT under DISABLE_REGISTRATION=true creates user and auto-joins sole org
    process.env.GENERIC_OIDC_DEFAULT_ROLE = "VIEWER";
    const txCookie = encryptOAuthTx(
      {
        provider: "generic-oidc",
        state: "st-1",
        codeVerifier: "cv-1",
        nonce: "nc-1",
        returnTo: "/dashboard",
      },
      jwtSecret,
    );

    vi.mocked(oidcProviderMock.exchangeCallback!).mockResolvedValueOnce({
      provider: "generic-oidc",
      providerAccountId: "oidc-sub-1",
      email: "jit@example.com",
      emailVerified: true,
      name: "JIT User",
    });
    oauthIdentityRepo.findByProviderAccount.mockResolvedValueOnce(null);
    userRepo.findPublicByEmail.mockResolvedValueOnce(null);
    userRepo.createUser.mockResolvedValueOnce({
      ...baseUser,
      id: "user-jit",
      email: "jit@example.com",
      name: "JIT User",
      emailVerifiedAt: now,
    });
    orgRepo.findSoleActive.mockResolvedValueOnce({
      id: "org-sole",
      name: "Sole Org",
      slug: "sole-org",
      logoUrl: null,
      createdAt: now,
      updatedAt: now,
    });
    orgMemberRepo.findMembership.mockResolvedValueOnce(null);
    workspaceRepo.findDefaultInOrg.mockResolvedValueOnce({ id: "ws-default" });

    const oidcResult = await service.completeOAuthCallback(
      "generic-oidc",
      new URL("http://localhost:4000/api/auth/oauth/generic-oidc/callback?code=c&state=st-1"),
      txCookie,
    );

    expect(oidcResult.redirectUrl).toBe("http://localhost:3000/dashboard");
    expect(orgMemberRepo.create).toHaveBeenCalledWith(
      {
        organizationId: "org-sole",
        userId: "user-jit",
        roleId: "role-VIEWER",
      },
      expect.any(Object),
    );
    expect(workspaceMemberRepo.upsertMember).toHaveBeenCalledWith(
      {
        workspaceId: "ws-default",
        userId: "user-jit",
        roleId: null,
      },
      expect.any(Object),
    );
    expect(billingService.assertMemberQuotaTx).toHaveBeenCalledWith(expect.any(Object), "org-sole");
  });

  it("refuses to auto-link unverified external email collisions with 409 Conflict (AC-3)", async () => {
    const txCookie = encryptOAuthTx(
      {
        provider: "github",
        state: "st-2",
        codeVerifier: "cv-2",
        nonce: "nc-2",
        returnTo: "/",
      },
      jwtSecret,
    );

    vi.mocked(githubProviderMock.exchangeCallback!).mockResolvedValueOnce({
      provider: "github",
      providerAccountId: "gh-123",
      email: "alice@example.com",
      emailVerified: false,
      name: "Alice GH",
    });
    oauthIdentityRepo.findByProviderAccount.mockResolvedValueOnce(null);
    userRepo.findPublicByEmail.mockResolvedValueOnce({
      ...baseUser,
      deletedAt: null,
    });

    await expect(
      service.completeOAuthCallback(
        "github",
        new URL("http://localhost:4000/api/auth/oauth/github/callback?code=c&state=st-2"),
        txCookie,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it("handles forgot-password anti-enumeration and single-use reset-password with session revocation (AC-6)", async () => {
    userRepo.findPublicByEmail.mockResolvedValueOnce(null);
    const missingRes = await service.forgotPassword({ email: "unknown@example.com" });
    expect(missingRes).toEqual({ accepted: true });
    expect(mailer.sendPasswordResetEmail).not.toHaveBeenCalled();

    userRepo.findPublicByEmail.mockResolvedValueOnce(baseUser);
    passwordResetRepo.create.mockResolvedValueOnce({ id: "pr-1" });
    const foundRes = await service.forgotPassword({ email: "alice@example.com" });
    expect(foundRes).toEqual({ accepted: true });
    expect(mailer.sendPasswordResetEmail).toHaveBeenCalledTimes(1);

    // Invalid/expired reset token -> 400
    passwordResetRepo.findByTokenHash.mockResolvedValueOnce(null);
    await expect(
      service.resetPassword({ token: "bad-token", newPassword: "NewPassword123!" }),
    ).rejects.toThrow(BadRequestException);

    // Valid token -> consumes & revokes all sessions
    passwordResetRepo.findByTokenHash.mockResolvedValueOnce({
      id: "pr-1",
      userId: "user-1",
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      createdAt: now,
    });
    userRepo.findPublicById.mockResolvedValueOnce(baseUser);

    const resetRes = await service.resetPassword({
      token: "good-token",
      newPassword: "NewPassword123!",
    });
    expect(resetRes).toEqual({ reset: true });
    expect(passwordResetRepo.consumeAndResetPassword).toHaveBeenCalledWith(
      expect.objectContaining({
        tokenId: "pr-1",
        userId: "user-1",
        newPasswordHash: expect.stringMatching(/^scrypt:v1:16384:8:1:/),
      }),
    );

    // SEC-M2: Concurrent reset loser (consumeAndResetPassword returns false) throws 400
    passwordResetRepo.findByTokenHash.mockResolvedValueOnce({
      id: "pr-1",
      userId: "user-1",
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      createdAt: now,
    });
    userRepo.findPublicById.mockResolvedValueOnce(baseUser);
    passwordResetRepo.consumeAndResetPassword.mockResolvedValueOnce(false);
    await expect(
      service.resetPassword({ token: "raced-token", newPassword: "NewPassword123!" }),
    ).rejects.toThrow(BadRequestException);
  });

  it("blocks OAuth pre-ATO on unverified local accounts, rejects unverified new OAuth users, and sets emailVerifiedAt on invite signup (SEC-H1)", async () => {
    const makeTxCookie = (state: string) =>
      encryptOAuthTx(
        {
          provider: "google",
          state,
          codeVerifier: "cv-h1",
          nonce: "nc-h1",
          returnTo: "/dashboard",
        },
        jwtSecret,
      );

    // 1. Existing local account with emailVerifiedAt === null -> 409 Conflict even when Google emailVerified === true
    vi.mocked(googleProviderMock.exchangeCallback!).mockResolvedValueOnce({
      provider: "google",
      providerAccountId: "g-sub-1",
      email: "victim@example.com",
      emailVerified: true,
      name: "Victim",
    });
    oauthIdentityRepo.findByProviderAccount.mockResolvedValueOnce(null);
    userRepo.findPublicByEmail.mockResolvedValueOnce({
      ...baseUser,
      email: "victim@example.com",
      emailVerifiedAt: null,
      deletedAt: null,
    });

    await expect(
      service.completeOAuthCallback(
        "google",
        new URL("http://localhost:4000/api/auth/oauth/google/callback?code=c&state=st-unv"),
        makeTxCookie("st-unv"),
      ),
    ).rejects.toThrow(ConflictException);
    expect(oauthIdentityRepo.create).not.toHaveBeenCalled();

    // 2. Existing local account with emailVerifiedAt !== null -> links cleanly
    vi.mocked(googleProviderMock.exchangeCallback!).mockResolvedValueOnce({
      provider: "google",
      providerAccountId: "g-sub-2",
      email: "verified@example.com",
      emailVerified: true,
      name: "Verified User",
    });
    oauthIdentityRepo.findByProviderAccount.mockResolvedValueOnce(null);
    userRepo.findPublicByEmail.mockResolvedValueOnce({
      ...baseUser,
      id: "user-verified",
      email: "verified@example.com",
      emailVerifiedAt: now,
      deletedAt: null,
    });
    refreshTokenRepo.create.mockResolvedValueOnce({ id: "rt-linked" });

    const linked = await service.completeOAuthCallback(
      "google",
      new URL("http://localhost:4000/api/auth/oauth/google/callback?code=c&state=st-ver"),
      makeTxCookie("st-ver"),
    );
    expect(linked.redirectUrl).toBe("http://localhost:3000/dashboard");
    expect(oauthIdentityRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-verified",
        provider: "google",
        providerAccountId: "g-sub-2",
      }),
    );

    // 3. Brand-new OAuth user with emailVerified === false -> 409 Conflict (blocks unverified OAuth pre-squatting)
    vi.mocked(googleProviderMock.exchangeCallback!).mockResolvedValueOnce({
      provider: "google",
      providerAccountId: "g-sub-unv-new",
      email: "new-unverified@example.com",
      emailVerified: false,
      name: "Unverified New",
    });
    oauthIdentityRepo.findByProviderAccount.mockResolvedValueOnce(null);
    userRepo.findPublicByEmail.mockResolvedValueOnce(null);

    await expect(
      service.completeOAuthCallback(
        "google",
        new URL("http://localhost:4000/api/auth/oauth/google/callback?code=c&state=st-new-unv"),
        makeTxCookie("st-new-unv"),
      ),
    ).rejects.toThrow(ConflictException);
    expect(userRepo.createUser).not.toHaveBeenCalled();

    // 4. Invite-based password register MUST NOT set emailVerifiedAt because createInvite returns inviteUrl
    //    directly to org admins (preventing self-issued org-invite pre-ATO before OAuth linking).
    orgInvitesService.validatePendingInviteForEmail.mockResolvedValueOnce({ id: "inv-sec-h1" });
    userRepo.findPublicByEmail.mockResolvedValueOnce(null);
    userRepo.createUser.mockResolvedValueOnce({
      ...baseUser,
      id: "user-invited-unverified",
      email: "invited@example.com",
      emailVerifiedAt: null,
    });
    orgInvitesService.acceptInvite.mockResolvedValueOnce({
      organizationId: "org-1",
      roleKey: "MEMBER",
    });
    refreshTokenRepo.create.mockResolvedValueOnce({ id: "rt-inv" });

    await service.register({
      email: "invited@example.com",
      password: "Password1234!",
      name: "Invited",
      inviteToken: "invite-tok-1",
    });
    const invitedCreateArg = userRepo.createUser.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(invitedCreateArg.email).toBe("invited@example.com");
    expect(invitedCreateArg.emailVerifiedAt).toBeUndefined();
  });

  it("revokes refresh family and throws 401 when atomic rotateToken loses a concurrency race (SEC-M2)", async () => {
    refreshTokenRepo.findByTokenHash.mockResolvedValueOnce({
      id: "rt-race",
      userId: "user-1",
      familyId: "fam-race",
      expiresAt: new Date(Date.now() + 3600_000),
      revokedAt: null,
      replacedByTokenId: null,
    });
    userRepo.findPublicById.mockResolvedValueOnce(baseUser);
    refreshTokenRepo.rotateToken.mockResolvedValueOnce(null);

    await expect(service.refresh("concurrent-raw-token")).rejects.toThrow(UnauthorizedException);
    expect(refreshTokenRepo.revokeFamily).toHaveBeenCalledWith("fam-race");
  });

  it("rejects generic-oidc JIT organization join with 402 when sso entitlement is disabled (F034)", async () => {
    const makeTxCookie = (state: string) =>
      encryptOAuthTx(
        {
          provider: "generic-oidc",
          state,
          codeVerifier: "verifier-jit-1234567890",
          nonce: "nc-sso-1",
          returnTo: "/dashboard",
        },
        jwtSecret,
      );

    vi.mocked(oidcProviderMock.exchangeCallback!).mockResolvedValueOnce({
      provider: "generic-oidc",
      providerAccountId: "oidc-sub-sso-1",
      email: "sso.user@example.edu",
      emailVerified: true,
      name: "SSO Learner",
    });
    oauthIdentityRepo.findByProviderAccount.mockResolvedValueOnce(null);
    userRepo.findPublicByEmail.mockResolvedValueOnce(null);
    userRepo.createUser.mockResolvedValueOnce({
      ...baseUser,
      id: "user-sso-1",
      email: "sso.user@example.edu",
      emailVerifiedAt: now,
    });
    orgRepo.findSoleActive.mockResolvedValueOnce({
      id: "org-sso-1",
      name: "Acme",
      slug: "acme",
    });
    orgMemberRepo.findMembership.mockResolvedValueOnce(null);

    const ssoError = Object.assign(new Error("SSO entitlement required"), { status: 402 });
    (
      billingService as unknown as { assertEntitlement: ReturnType<typeof vi.fn> }
    ).assertEntitlement = vi.fn().mockRejectedValueOnce(ssoError);

    await expect(
      service.completeOAuthCallback(
        "generic-oidc",
        new URL("http://localhost:4000/api/auth/oauth/generic-oidc/callback?code=c&state=st-sso"),
        makeTxCookie("st-sso"),
      ),
    ).rejects.toBe(ssoError);
    expect(orgMemberRepo.create).not.toHaveBeenCalled();
  });

  describe("F038 Personal Account, Avatar, Password & Session Management", () => {
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const validWebp = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);

    it("includes hasPassword in getMe and trims display name on updateProfile (AC-3, AC-4)", async () => {
      userRepo.findPublicById.mockResolvedValueOnce(baseUser);
      userRepo.hasPasswordById.mockResolvedValueOnce(false);

      const me = await service.getMe(baseUser.id);
      expect(me.user.hasPassword).toBe(false);

      userRepo.findPublicById.mockResolvedValueOnce(baseUser);
      userRepo.updateProfile.mockResolvedValueOnce({ ...baseUser, name: "Alice Lovelace" });
      userRepo.hasPasswordById.mockResolvedValueOnce(true);

      const updated = await service.updateProfile(baseUser.id, { name: "  Alice Lovelace  " });
      expect(userRepo.updateProfile).toHaveBeenCalledWith(baseUser.id, { name: "Alice Lovelace" });
      expect(updated.user.name).toBe("Alice Lovelace");
      expect(updated.user.hasPassword).toBe(true);

      userRepo.findPublicById.mockResolvedValueOnce(baseUser);
      await expect(service.updateProfile(baseUser.id, { name: "   " })).rejects.toThrow(
        BadRequestException,
      );
    });

    it("validates PNG/JPEG/WebP magic bytes, rejects spoofed/oversized payloads, rolls back orphan upload on DB error, and cleans up prior avatar (AC-5)", async () => {
      const priorAvatarUrl = `http://localhost:4000/api/public/avatars/${baseUser.id}/11111111-1111-4111-8111-111111111111.png`;
      userRepo.findPublicById.mockResolvedValue({ ...baseUser, avatarUrl: priorAvatarUrl });

      userRepo.updateProfile.mockImplementationOnce(
        async (_id: string, data: { avatarUrl?: string | null }) => ({
          ...baseUser,
          avatarUrl: data.avatarUrl ?? null,
        }),
      );
      const pngRes = await service.uploadAvatar(baseUser.id, {
        mimeType: "image/png",
        imageBase64: `data:image/png;base64,${validPng.toString("base64")}`,
      });
      expect(pngRes.user.avatarUrl).toMatch(
        new RegExp(`^http://localhost:4000/api/public/avatars/${baseUser.id}/[0-9a-f-]{36}\\.png$`),
      );
      expect(storageServiceMock.upload).toHaveBeenCalledWith(
        expect.objectContaining({
          contentType: "image/png",
          cacheControl: "public, max-age=31536000, immutable",
        }),
      );
      expect(storageServiceMock.delete).toHaveBeenCalledWith(
        `public/avatars/${baseUser.id}/11111111-1111-4111-8111-111111111111.png`,
      );

      userRepo.updateProfile.mockImplementationOnce(
        async (_id: string, data: { avatarUrl?: string | null }) => ({
          ...baseUser,
          avatarUrl: data.avatarUrl ?? null,
        }),
      );
      const jpgRes = await service.uploadAvatar(baseUser.id, {
        mimeType: "image/jpeg",
        imageBase64: validJpeg.toString("base64"),
      });
      expect(jpgRes.user.avatarUrl).toMatch(/\.jpg$/);

      userRepo.updateProfile.mockImplementationOnce(
        async (_id: string, data: { avatarUrl?: string | null }) => ({
          ...baseUser,
          avatarUrl: data.avatarUrl ?? null,
        }),
      );
      const webpRes = await service.uploadAvatar(baseUser.id, {
        mimeType: "image/webp",
        imageBase64: validWebp.toString("base64"),
      });
      expect(webpRes.user.avatarUrl).toMatch(/\.webp$/);

      await expect(
        service.uploadAvatar(baseUser.id, {
          mimeType: "image/png",
          imageBase64: Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64"),
        }),
      ).rejects.toThrow(BadRequestException);

      const oversized = Buffer.concat([validPng, Buffer.alloc(2 * 1024 * 1024)]);
      await expect(
        service.uploadAvatar(baseUser.id, {
          mimeType: "image/png",
          imageBase64: oversized.toString("base64"),
        }),
      ).rejects.toThrow(BadRequestException);

      storageServiceMock.delete.mockClear();
      userRepo.updateProfile.mockRejectedValueOnce(new Error("DB timeout"));
      await expect(
        service.uploadAvatar(baseUser.id, {
          mimeType: "image/png",
          imageBase64: validPng.toString("base64"),
        }),
      ).rejects.toThrow("DB timeout");
      expect(storageServiceMock.delete).toHaveBeenCalledTimes(1);

      storageServiceMock.delete.mockClear();
      userRepo.updateProfile.mockResolvedValueOnce({ ...baseUser, avatarUrl: null });
      const removed = await service.removeAvatar(baseUser.id);
      expect(removed.user.avatarUrl).toBeNull();
      expect(storageServiceMock.delete).toHaveBeenCalledWith(
        `public/avatars/${baseUser.id}/11111111-1111-4111-8111-111111111111.png`,
      );
    });

    it("serves managed avatars via StorageService and rejects path traversal filenames (AC-5)", async () => {
      await expect(service.getPublicAvatar(baseUser.id, "../secret.png")).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.getPublicAvatar(baseUser.id, "not-a-uuid.svg")).rejects.toThrow(
        NotFoundException,
      );

      storageServiceMock.get.mockResolvedValueOnce({ body: validPng });
      const fileName = "22222222-2222-4222-8222-222222222222.png";
      const avatar = await service.getPublicAvatar(baseUser.id, fileName.toUpperCase());
      expect(avatar).toEqual({ body: validPng, contentType: "image/png" });
      expect(storageServiceMock.get).toHaveBeenCalledWith(
        `public/avatars/${baseUser.id}/${fileName}`,
      );

      storageServiceMock.get.mockRejectedValueOnce(new Error("NoSuchKey"));
      await expect(service.getPublicAvatar(baseUser.id, fileName)).rejects.toThrow(
        NotFoundException,
      );
    });

    it("updates password atomically, revokes other active sessions + unused reset tokens, sends best-effort alert email, and handles OAuth-only initial set (AC-6, AC-7)", async () => {
      const existingHash = await localProvider.hashPassword("OldPassword123!");
      const currentRawRefresh = "current-browser-refresh-token";
      refreshTokenRepo.findByTokenHash.mockImplementation(async (hash: string) =>
        hash === hashOpaqueToken(currentRawRefresh)
          ? {
              id: "rft-current",
              userId: baseUser.id,
              familyId: "fam-current",
              expiresAt: new Date(Date.now() + 3600_000),
              revokedAt: null,
              replacedByTokenId: null,
            }
          : null,
      );

      userRepo.findAuthCredentialsById.mockResolvedValueOnce({
        id: baseUser.id,
        email: baseUser.email,
        name: baseUser.name,
        passwordHash: existingHash,
        deletedAt: null,
        suspendedAt: null,
      });
      await expect(
        service.changePassword(baseUser.id, { newPassword: "NewPassword123!" }, currentRawRefresh),
      ).rejects.toThrow(BadRequestException);

      userRepo.findAuthCredentialsById.mockResolvedValueOnce({
        id: baseUser.id,
        email: baseUser.email,
        name: baseUser.name,
        passwordHash: existingHash,
        deletedAt: null,
        suspendedAt: null,
      });
      try {
        await service.changePassword(
          baseUser.id,
          { currentPassword: "WrongPassword!", newPassword: "NewPassword123!" },
          currentRawRefresh,
        );
        expect.fail("Expected UnauthorizedException");
      } catch (err) {
        expect(err).toBeInstanceOf(UnauthorizedException);
        expect((err as UnauthorizedException).getResponse()).toMatchObject({
          code: "INVALID_CURRENT_PASSWORD",
        });
      }

      userRepo.findAuthCredentialsById.mockResolvedValueOnce({
        id: baseUser.id,
        email: baseUser.email,
        name: baseUser.name,
        passwordHash: existingHash,
        deletedAt: null,
        suspendedAt: null,
      });
      await expect(
        service.changePassword(
          baseUser.id,
          { currentPassword: "OldPassword123!", newPassword: "OldPassword123!" },
          currentRawRefresh,
        ),
      ).rejects.toThrow(BadRequestException);

      const txMock = {
        user: { update: vi.fn().mockResolvedValue({ id: baseUser.id }) },
        refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
        passwordResetToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      prismaMock.$transaction.mockImplementationOnce(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      );
      userRepo.findAuthCredentialsById.mockResolvedValueOnce({
        id: baseUser.id,
        email: baseUser.email,
        name: baseUser.name,
        passwordHash: existingHash,
        deletedAt: null,
        suspendedAt: null,
      });
      vi.mocked(mailer.sendPasswordChangedEmail!).mockRejectedValueOnce(new Error("SMTP down"));

      const changed = await service.changePassword(
        baseUser.id,
        { currentPassword: "OldPassword123!", newPassword: "NewPassword123!" },
        currentRawRefresh,
      );
      expect(changed).toEqual({
        updated: true,
        action: "changed",
        revokedOtherSessions: 2,
      });
      expect(txMock.user.update).toHaveBeenCalledTimes(1);
      expect(txMock.refreshToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: baseUser.id,
            revokedAt: null,
            familyId: { not: "fam-current" },
          }),
        }),
      );
      expect(txMock.passwordResetToken.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: baseUser.id, usedAt: null },
        }),
      );
      expect(mailer.sendPasswordChangedEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: baseUser.email,
          action: "changed",
          forgotPasswordUrl: "http://localhost:3000/forgot-password",
        }),
      );

      prismaMock.$transaction.mockImplementationOnce(
        async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock),
      );
      userRepo.findAuthCredentialsById.mockResolvedValueOnce({
        id: baseUser.id,
        email: baseUser.email,
        name: baseUser.name,
        passwordHash: null,
        deletedAt: null,
        suspendedAt: null,
      });
      const initialSet = await service.changePassword(
        baseUser.id,
        { newPassword: "InitialPassword123!" },
        currentRawRefresh,
      );
      expect(initialSet.action).toBe("set");
    });

    it("lists active sessions sorted with isCurrent first without leaking tokenHash/familyId, and enforces session revocation boundaries (AC-8)", async () => {
      const currentRawRefresh = "active-cookie-token";
      const earlier = new Date("2026-12-26T10:00:00.000Z");
      const later = new Date("2026-12-27T10:00:00.000Z");
      const expires = new Date(Date.now() + 7 * 24 * 3600_000);

      userRepo.findPublicById.mockResolvedValue(baseUser);
      userRepo.hasPasswordById.mockResolvedValue(true);
      refreshTokenRepo.findByTokenHash.mockImplementation(async (hash: string) =>
        hash === hashOpaqueToken(currentRawRefresh)
          ? {
              id: "rft-1",
              userId: baseUser.id,
              familyId: "fam-1",
              expiresAt: expires,
              revokedAt: null,
              replacedByTokenId: null,
            }
          : null,
      );
      oauthIdentityRepo.listPublicByUserId.mockResolvedValueOnce([
        {
          id: "oai-1",
          provider: "google",
          email: "alice@example.com",
          displayName: "Alice",
          avatarUrl: null,
          createdAt: earlier,
        },
      ]);
      refreshTokenRepo.listActiveByUserId.mockResolvedValueOnce([
        {
          id: "rft-2",
          familyId: "fam-2",
          userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/126.0",
          ipAddress: "203.0.113.42",
          createdAt: later,
          expiresAt: expires,
        },
        {
          id: "rft-1",
          familyId: "fam-1",
          userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0.0.0",
          ipAddress: "198.51.100.7",
          createdAt: earlier,
          expiresAt: expires,
        },
      ]);

      const security = await service.getAccountSecurity(baseUser.id, currentRawRefresh);
      expect(security.sessions).toHaveLength(2);
      expect(security.sessions[0]?.id).toBe("rft-1");
      expect(security.sessions[0]?.isCurrent).toBe(true);
      expect(security.sessions[0]?.deviceSummary).toBe("Chrome on macOS");
      expect(security.sessions[0]?.ipAddress).toBe("198.51.100.7");
      expect(security.sessions[1]?.isCurrent).toBe(false);
      expect(security.sessions[1]?.deviceSummary).toBe("Firefox on Windows");
      expect(security.sessions[0]).not.toHaveProperty("familyId");
      expect(security.sessions[0]).not.toHaveProperty("tokenHash");

      refreshTokenRepo.findActiveByIdForUser.mockResolvedValueOnce(null);
      await expect(service.revokeSession(baseUser.id, "rft-99", currentRawRefresh)).rejects.toThrow(
        NotFoundException,
      );

      refreshTokenRepo.findActiveByIdForUser.mockResolvedValueOnce({
        id: "rft-1",
        familyId: "fam-1",
      });
      await expect(service.revokeSession(baseUser.id, "rft-1", currentRawRefresh)).rejects.toThrow(
        BadRequestException,
      );

      refreshTokenRepo.findActiveByIdForUser.mockResolvedValueOnce({
        id: "rft-2",
        familyId: "fam-2",
      });
      const revokedOne = await service.revokeSession(baseUser.id, "rft-2", currentRawRefresh);
      expect(revokedOne).toEqual({ revoked: true });
      expect(refreshTokenRepo.revokeFamilyForUser).toHaveBeenCalledWith(
        baseUser.id,
        "fam-2",
        expect.any(Date),
      );

      await expect(service.revokeOtherSessions(baseUser.id, undefined)).rejects.toThrow(
        BadRequestException,
      );

      refreshTokenRepo.revokeAllExceptFamilyForUser.mockResolvedValueOnce(3);
      const revokedOthers = await service.revokeOtherSessions(baseUser.id, currentRawRefresh);
      expect(revokedOthers).toEqual({ revokedCount: 3 });
    });
  });
});
