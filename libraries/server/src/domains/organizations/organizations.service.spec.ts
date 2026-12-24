import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
} from "@nestjs/common";
import { OrganizationsService } from "./organizations.service.js";
import { OrgInvitesService } from "./org-invites.service.js";
import { RolesService } from "../rbac/roles.service.js";
import { SYSTEM_ROLES } from "../rbac/rbac.constants.js";
import type { AuthMailerPort } from "../../providers/mail/auth-mailer.port.js";

describe("OrganizationsService & OrgInvitesService", () => {
  const originalEnv = { ...process.env };
  const now = new Date();

  let roleRepo: {
    upsertSystemRole: ReturnType<typeof vi.fn>;
    findByKey: ReturnType<typeof vi.fn>;
    findAll: ReturnType<typeof vi.fn>;
  };
  let orgRepo: {
    countActive: ReturnType<typeof vi.fn>;
    findActiveById: ReturnType<typeof vi.fn>;
    findActiveBySlug: ReturnType<typeof vi.fn>;
    findBrandingInternalById: ReturnType<typeof vi.fn>;
    listActiveForUser: ReturnType<typeof vi.fn>;
    createWithDefaultWorkspaceAndOwner: ReturnType<typeof vi.fn>;
    updateActive: ReturnType<typeof vi.fn>;
    softDeleteWithWorkspaces: ReturnType<typeof vi.fn>;
  };
  let orgMemberRepo: {
    findMembership: ReturnType<typeof vi.fn>;
    findActiveContext: ReturnType<typeof vi.fn>;
    listByOrganization: ReturnType<typeof vi.fn>;
    hasAnyOwnerRole: ReturnType<typeof vi.fn>;
    countOwners: ReturnType<typeof vi.fn>;
    updateRole: ReturnType<typeof vi.fn>;
    removeMemberAndWorkspaceMembers: ReturnType<typeof vi.fn>;
  };
  let orgInviteRepo: {
    create: ReturnType<typeof vi.fn>;
    listPendingByOrganization: ReturnType<typeof vi.fn>;
    findByTokenHash: ReturnType<typeof vi.fn>;
    revokeById: ReturnType<typeof vi.fn>;
    acceptInviteAtomic: ReturnType<typeof vi.fn>;
  };
  let workspaceRepo: {
    findActiveByIdInOrg: ReturnType<typeof vi.fn>;
    findDefaultInOrg: ReturnType<typeof vi.fn>;
  };
  let userRepo: {
    findPublicById: ReturnType<typeof vi.fn>;
  };
  let mailer: AuthMailerPort;
  let rolesService: RolesService;
  let billingService: {
    assertMemberQuotaTx: ReturnType<typeof vi.fn>;
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
  };
  let orgsService: OrganizationsService;
  let invitesService: OrgInvitesService;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      DISABLE_REGISTRATION: "false",
      FRONTEND_URL: "http://localhost:3000",
    };
    prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    billingService = {
      assertMemberQuotaTx: vi.fn().mockResolvedValue(undefined),
    };

    roleRepo = {
      upsertSystemRole: vi.fn(),
      findByKey: vi.fn().mockImplementation((key: keyof typeof SYSTEM_ROLES) => ({
        id: `role-${key}`,
        key,
        displayName: SYSTEM_ROLES[key].displayName,
        description: SYSTEM_ROLES[key].description,
        permissions: [...SYSTEM_ROLES[key].permissions],
        isSystem: true,
      })),
      findAll: vi.fn(),
    };
    orgRepo = {
      countActive: vi.fn(),
      findActiveById: vi.fn(),
      findActiveBySlug: vi.fn(),
      findBrandingInternalById: vi.fn().mockResolvedValue(null),
      listActiveForUser: vi.fn(),
      createWithDefaultWorkspaceAndOwner: vi.fn(),
      updateActive: vi.fn(),
      softDeleteWithWorkspaces: vi.fn(),
    };
    orgMemberRepo = {
      findMembership: vi.fn(),
      findActiveContext: vi.fn(),
      listByOrganization: vi.fn(),
      hasAnyOwnerRole: vi.fn(),
      countOwners: vi.fn(),
      updateRole: vi.fn(),
      removeMemberAndWorkspaceMembers: vi.fn(),
    };
    orgInviteRepo = {
      create: vi.fn(),
      listPendingByOrganization: vi.fn(),
      findByTokenHash: vi.fn(),
      revokeById: vi.fn(),
      acceptInviteAtomic: vi.fn(),
    };
    workspaceRepo = {
      findActiveByIdInOrg: vi.fn(),
      findDefaultInOrg: vi.fn(),
    };
    userRepo = {
      findPublicById: vi.fn(),
    };
    mailer = {
      sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
      sendOrgInviteEmail: vi.fn().mockResolvedValue(undefined),
      sendEmailVerificationEmail: vi.fn().mockResolvedValue(undefined),
    };

    rolesService = new RolesService(roleRepo as never);
    orgsService = new OrganizationsService(orgRepo as never, orgMemberRepo as never, rolesService);
    invitesService = new OrgInvitesService(
      prismaMock as never,
      orgInviteRepo as never,
      orgRepo as never,
      workspaceRepo as never,
      userRepo as never,
      rolesService,
      billingService as never,
      mailer,
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("enforces DISABLE_REGISTRATION=true org creation bootstrap & existing-owner rule (AC-4)", async () => {
    process.env.DISABLE_REGISTRATION = "true";

    // Bootstrap orgCount === 0 allowed
    orgRepo.countActive.mockResolvedValueOnce(0);
    orgRepo.findActiveBySlug.mockResolvedValueOnce(null);
    orgRepo.createWithDefaultWorkspaceAndOwner.mockResolvedValueOnce({
      organization: {
        id: "org-1",
        name: "Acme",
        slug: "acme",
        logoUrl: null,
        createdAt: now,
        updatedAt: now,
      },
      defaultWorkspace: { id: "ws-1", name: "Default", slug: "default", isDefault: true },
    });

    await expect(
      orgsService.createOrganization("user-1", { name: "Acme", slug: "acme" }),
    ).resolves.toMatchObject({ organization: { slug: "acme" } });

    // Non-owner blocked when orgCount >= 1
    orgRepo.countActive.mockResolvedValueOnce(1);
    orgMemberRepo.hasAnyOwnerRole.mockResolvedValueOnce(false);
    await expect(
      orgsService.createOrganization("user-2", { name: "Other", slug: "other" }),
    ).rejects.toThrow(ForbiddenException);

    // Duplicate slug returns 409
    orgRepo.countActive.mockResolvedValueOnce(1);
    orgMemberRepo.hasAnyOwnerRole.mockResolvedValueOnce(true);
    orgRepo.findActiveBySlug.mockResolvedValueOnce({ id: "org-1" });
    await expect(
      orgsService.createOrganization("user-1", { name: "Acme 2", slug: "acme" }),
    ).rejects.toThrow(ConflictException);
  });

  it("blocks removing or demoting the last OWNER and blocks ADMIN from touching OWNER (AC-7)", async () => {
    orgMemberRepo.findMembership.mockResolvedValue({
      id: "m-1",
      organizationId: "org-1",
      userId: "owner-1",
      role: {
        id: "role-OWNER",
        key: "OWNER",
        displayName: "Owner",
        description: null,
        permissions: [],
        isSystem: true,
      },
      createdAt: now,
      updatedAt: now,
    });

    // ADMIN cannot demote or remove OWNER
    await expect(
      orgsService.updateMemberRole("org-1", "ADMIN", "owner-1", "MEMBER"),
    ).rejects.toThrow(ForbiddenException);
    await expect(orgsService.removeMember("org-1", "ADMIN", "owner-1")).rejects.toThrow(
      ForbiddenException,
    );

    // Last OWNER cannot be demoted or removed
    orgMemberRepo.countOwners.mockResolvedValue(1);
    await expect(
      orgsService.updateMemberRole("org-1", "OWNER", "owner-1", "ADMIN"),
    ).rejects.toThrow(BadRequestException);
    await expect(orgsService.removeMember("org-1", "OWNER", "owner-1")).rejects.toThrow(
      BadRequestException,
    );
  });

  it("enforces invite email matching, returns one-time inviteUrl, and assigns default workspace for MEMBER (AC-6)", async () => {
    orgRepo.findActiveById.mockResolvedValue({
      id: "org-1",
      name: "Acme",
      slug: "acme",
      logoUrl: null,
      createdAt: now,
      updatedAt: now,
    });
    userRepo.findPublicById.mockResolvedValue({ id: "owner-1", name: "Owner" });
    orgInviteRepo.create.mockResolvedValue({
      id: "inv-1",
      organizationId: "org-1",
      workspaceId: null,
      email: "invitee@example.com",
      roleId: "role-MEMBER",
      invitedByUserId: "owner-1",
      expiresAt: new Date(Date.now() + 86_400_000),
      acceptedAt: null,
      revokedAt: null,
      createdAt: now,
      role: {
        id: "role-MEMBER",
        key: "MEMBER",
        displayName: "Member",
        description: null,
        permissions: [],
        isSystem: true,
      },
      workspace: null,
    });

    // ADMIN cannot invite OWNER
    await expect(
      invitesService.createInvite("org-1", "admin-1", "ADMIN", {
        email: "x@example.com",
        roleKey: "OWNER",
      }),
    ).rejects.toThrow(ForbiddenException);

    const created = await invitesService.createInvite("org-1", "owner-1", "OWNER", {
      email: "Invitee@Example.com",
      roleKey: "MEMBER",
    });
    expect(created.inviteUrl).toContain("http://localhost:3000/invites/accept?token=");
    expect(created.invite).not.toHaveProperty("tokenHash");
    expect(mailer.sendOrgInviteEmail).toHaveBeenCalledTimes(1);

    // Inspect and accept
    const inviteRow = {
      ...created.invite,
      organization: { id: "org-1", name: "Acme", slug: "acme", deletedAt: null },
    };
    orgInviteRepo.findByTokenHash.mockResolvedValue(inviteRow);

    const inspected = await invitesService.inspectInvite("raw-token");
    expect(inspected.organizationName).toBe("Acme");
    expect(inspected.invitedEmail).toBe("invitee@example.com");

    // Email mismatch -> 403
    await expect(
      invitesService.acceptInvite("raw-token", { id: "u-wrong", email: "other@example.com" }),
    ).rejects.toThrow(ForbiddenException);

    // Case-insensitive match -> attaches default workspace for MEMBER
    workspaceRepo.findDefaultInOrg.mockResolvedValueOnce({ id: "ws-default" });
    orgInviteRepo.acceptInviteAtomic.mockResolvedValueOnce({
      organizationId: "org-1",
      workspaceId: "ws-default",
    });
    const accepted = await invitesService.acceptInvite("raw-token", {
      id: "u-right",
      email: "INVITEE@example.com",
    });
    expect(accepted).toEqual({
      organizationId: "org-1",
      workspaceId: "ws-default",
      roleKey: "MEMBER",
    });

    // Expired invite -> 410 Gone
    orgInviteRepo.findByTokenHash.mockResolvedValueOnce({
      ...inviteRow,
      expiresAt: new Date(Date.now() - 1000),
    });
    await expect(invitesService.inspectInvite("expired-token")).rejects.toThrow(GoneException);
  });
});
