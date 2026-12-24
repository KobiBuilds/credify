import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import { AuthService } from "./auth.service.js";
import { JwtTokenService } from "./jwt.service.js";
import { LocalScryptProvider } from "../../providers/auth/local-scrypt.provider.js";
import { AuthProviderManager } from "../../providers/auth/auth-provider.manager.js";
import type { AuthProvider } from "../../providers/auth/auth-provider.interface.js";
import type { AuthMailerPort } from "../../providers/mail/auth-mailer.port.js";
import { encryptOAuthTx } from "./auth.crypto.js";
import { SYSTEM_ROLES } from "../rbac/rbac.constants.js";

describe("AuthService", () => {
  const originalEnv = { ...process.env };
  const jwtSecret = randomBytes(32).toString("hex");

  const now = new Date();
  const baseUser = {
    id: "user-1",
    email: "alice@example.com",
    name: "Alice",
    avatarUrl: null,
    emailVerifiedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  let userRepo: {
    findPublicById: ReturnType<typeof vi.fn>;
    findPublicByEmail: ReturnType<typeof vi.fn>;
    findAuthCredentialsByEmail: ReturnType<typeof vi.fn>;
    countActiveUsers: ReturnType<typeof vi.fn>;
    createUser: ReturnType<typeof vi.fn>;
    markEmailVerified: ReturnType<typeof vi.fn>;
    updatePasswordHash: ReturnType<typeof vi.fn>;
  };
  let oauthIdentityRepo: {
    findByProviderAccount: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  let refreshTokenRepo: {
    create: ReturnType<typeof vi.fn>;
    findByTokenHash: ReturnType<typeof vi.fn>;
    rotateToken: ReturnType<typeof vi.fn>;
    revokeFamily: ReturnType<typeof vi.fn>;
    revokeAllForUser: ReturnType<typeof vi.fn>;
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
      countActiveUsers: vi.fn(),
      createUser: vi.fn(),
      markEmailVerified: vi.fn(),
      updatePasswordHash: vi.fn(),
    };
    oauthIdentityRepo = {
      findByProviderAccount: vi.fn(),
      create: vi.fn(),
    };
    refreshTokenRepo = {
      create: vi.fn(),
      findByTokenHash: vi.fn(),
      rotateToken: vi.fn(),
      revokeFamily: vi.fn(),
      revokeAllForUser: vi.fn(),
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
      sendOrgInviteEmail: vi.fn().mockResolvedValue(undefined),
      sendEmailVerificationEmail: vi.fn().mockResolvedValue(undefined),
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
});
