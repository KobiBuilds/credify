import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrgInvitesService } from "./org-invites.service.js";
import { RolesService } from "../rbac/roles.service.js";
import { SYSTEM_ROLES } from "../rbac/rbac.constants.js";
import { PlanLimitExceededException } from "../billing/plan-limit-exceeded.exception.js";
import type { AuthMailerPort } from "../../providers/mail/auth-mailer.port.js";

describe("OrgInvitesService (Quota Enforcement)", () => {
  const now = new Date();

  let prismaMock: { $transaction: ReturnType<typeof vi.fn> };
  let orgInviteRepo: { create: ReturnType<typeof vi.fn> };
  let orgRepo: { findActiveById: ReturnType<typeof vi.fn> };
  let workspaceRepo: { findActiveByIdInOrg: ReturnType<typeof vi.fn> };
  let userRepo: { findPublicById: ReturnType<typeof vi.fn> };
  let billingService: { assertMemberQuotaTx: ReturnType<typeof vi.fn> };
  let mailer: AuthMailerPort;
  let service: OrgInvitesService;

  beforeEach(() => {
    prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ txTag: true })),
    };
    orgInviteRepo = {
      create: vi.fn().mockResolvedValue({
        id: "inv-1",
        organizationId: "org-1",
        workspaceId: null,
        email: "new@example.com",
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
      }),
    };
    orgRepo = {
      findActiveById: vi.fn().mockResolvedValue({
        id: "org-1",
        name: "Acme",
        slug: "acme",
        logoUrl: null,
        createdAt: now,
        updatedAt: now,
      }),
    };
    workspaceRepo = { findActiveByIdInOrg: vi.fn() };
    userRepo = { findPublicById: vi.fn().mockResolvedValue({ id: "owner-1", name: "Owner" }) };
    billingService = {
      assertMemberQuotaTx: vi.fn().mockResolvedValue(undefined),
    };
    mailer = {
      sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
      sendOrgInviteEmail: vi.fn().mockResolvedValue(undefined),
      sendEmailVerificationEmail: vi.fn().mockResolvedValue(undefined),
    };

    const roleRepo = {
      findByKey: vi.fn().mockImplementation((key: keyof typeof SYSTEM_ROLES) => ({
        id: `role-${key}`,
        key,
        displayName: SYSTEM_ROLES[key].displayName,
        description: SYSTEM_ROLES[key].description,
        permissions: [...SYSTEM_ROLES[key].permissions],
        isSystem: true,
      })),
      upsertSystemRole: vi.fn(),
    };

    service = new OrgInvitesService(
      prismaMock as never,
      orgInviteRepo as never,
      orgRepo as never,
      workspaceRepo as never,
      userRepo as never,
      new RolesService(roleRepo as never),
      billingService as never,
      mailer,
    );
  });

  it("checks member quota inside transaction and skips sending email when quota is exceeded (AC-6)", async () => {
    billingService.assertMemberQuotaTx.mockRejectedValueOnce(
      new PlanLimitExceededException({
        metric: "members",
        planKey: "free",
        currentUsage: 5,
        requestedDelta: 1,
        effectiveLimit: 5,
      }),
    );

    await expect(
      service.createInvite("org-1", "owner-1", "OWNER", {
        email: "sixth@example.com",
        roleKey: "MEMBER",
      }),
    ).rejects.toBeInstanceOf(PlanLimitExceededException);

    expect(orgInviteRepo.create).not.toHaveBeenCalled();
    expect(mailer.sendOrgInviteEmail).not.toHaveBeenCalled();
  });

  it("dispatches invite email only after transaction commits", async () => {
    await service.createInvite("org-1", "owner-1", "OWNER", {
      email: "fifth@example.com",
      roleKey: "MEMBER",
    });

    expect(billingService.assertMemberQuotaTx).toHaveBeenCalledWith({ txTag: true }, "org-1");
    expect(orgInviteRepo.create).toHaveBeenCalledWith(expect.any(Object), { txTag: true });
    expect(mailer.sendOrgInviteEmail).toHaveBeenCalledTimes(1);
  });
});
