import { beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { WorkspacesService } from "./workspaces.service.js";
import { RolesService } from "../rbac/roles.service.js";
import { SYSTEM_ROLES } from "../rbac/rbac.constants.js";

describe("WorkspacesService", () => {
  const now = new Date();
  const ws1 = {
    id: "ws-1",
    organizationId: "org-1",
    name: "Default",
    slug: "default",
    isDefault: true,
    createdAt: now,
    updatedAt: now,
  };

  let workspaceRepo: {
    listVisibleForUser: ReturnType<typeof vi.fn>;
    findActiveByIdInOrg: ReturnType<typeof vi.fn>;
    findActiveBySlugInOrg: ReturnType<typeof vi.fn>;
    countActiveInOrg: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    softDeleteAndPromoteDefaultIfNeeded: ReturnType<typeof vi.fn>;
  };
  let workspaceMemberRepo: {
    findMembership: ReturnType<typeof vi.fn>;
    listByWorkspace: ReturnType<typeof vi.fn>;
    upsertMember: ReturnType<typeof vi.fn>;
    removeMember: ReturnType<typeof vi.fn>;
  };
  let orgMemberRepo: {
    findMembership: ReturnType<typeof vi.fn>;
    listByOrganization: ReturnType<typeof vi.fn>;
  };
  let rolesService: RolesService;
  let billingService: {
    assertWorkspaceCreationQuotaTx: ReturnType<typeof vi.fn>;
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
  };
  let service: WorkspacesService;

  beforeEach(() => {
    prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    billingService = {
      assertWorkspaceCreationQuotaTx: vi.fn().mockResolvedValue(undefined),
    };
    workspaceRepo = {
      listVisibleForUser: vi.fn(),
      findActiveByIdInOrg: vi.fn(),
      findActiveBySlugInOrg: vi.fn(),
      countActiveInOrg: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      softDeleteAndPromoteDefaultIfNeeded: vi.fn(),
    };
    workspaceMemberRepo = {
      findMembership: vi.fn(),
      listByWorkspace: vi.fn(),
      upsertMember: vi.fn(),
      removeMember: vi.fn(),
    };
    orgMemberRepo = {
      findMembership: vi.fn(),
      listByOrganization: vi.fn(),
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

    rolesService = new RolesService(roleRepo as never);
    service = new WorkspacesService(
      prismaMock as never,
      workspaceRepo as never,
      workspaceMemberRepo as never,
      orgMemberRepo as never,
      rolesService,
      billingService as never,
    );
  });

  it("grants implicit workspace access to OWNER/ADMIN and restricts MEMBER/VIEWER to explicit WorkspaceMember rows (AC-5)", async () => {
    workspaceRepo.findActiveByIdInOrg.mockResolvedValue(ws1);

    const ownerCtx = await service.resolveWorkspaceContext("org-1", "ws-1", "u-owner", "OWNER");
    expect(ownerCtx.effectiveRoleKey).toBe("OWNER");
    expect(workspaceMemberRepo.findMembership).not.toHaveBeenCalled();

    const adminCtx = await service.resolveWorkspaceContext("org-1", "ws-1", "u-admin", "ADMIN");
    expect(adminCtx.effectiveRoleKey).toBe("ADMIN");

    // MEMBER without WorkspaceMember -> 403
    workspaceMemberRepo.findMembership.mockResolvedValueOnce(null);
    await expect(
      service.resolveWorkspaceContext("org-1", "ws-1", "u-member", "MEMBER"),
    ).rejects.toThrow(ForbiddenException);

    // VIEWER with explicit WorkspaceMember override to ADMIN -> effective ADMIN
    workspaceMemberRepo.findMembership.mockResolvedValueOnce({
      id: "wm-1",
      workspaceId: "ws-1",
      userId: "u-viewer",
      role: {
        id: "role-ADMIN",
        key: "ADMIN",
        displayName: "Admin",
        description: null,
        permissions: [],
        isSystem: true,
      },
      createdAt: now,
      updatedAt: now,
    });
    const elevatedCtx = await service.resolveWorkspaceContext(
      "org-1",
      "ws-1",
      "u-viewer",
      "VIEWER",
    );
    expect(elevatedCtx.effectiveRoleKey).toBe("ADMIN");

    // Cross-org workspace probe -> 403
    workspaceRepo.findActiveByIdInOrg.mockResolvedValueOnce(null);
    await expect(
      service.resolveWorkspaceContext("org-2", "ws-1", "u-owner", "OWNER"),
    ).rejects.toThrow(ForbiddenException);
  });

  it("blocks deleting the last active workspace and promotes default when deleting a default workspace (AC-7)", async () => {
    workspaceRepo.findActiveByIdInOrg.mockResolvedValue(ws1);
    workspaceRepo.countActiveInOrg.mockResolvedValueOnce(1);

    await expect(service.softDeleteWorkspace("org-1", "ws-1")).rejects.toThrow(BadRequestException);

    workspaceRepo.countActiveInOrg.mockResolvedValueOnce(2);
    const result = await service.softDeleteWorkspace("org-1", "ws-1");
    expect(result).toEqual({ deleted: true });
    expect(workspaceRepo.softDeleteAndPromoteDefaultIfNeeded).toHaveBeenCalledWith(
      "org-1",
      "ws-1",
      true,
    );
  });

  it("rejects adding a non-org-member to a workspace with 400 Bad Request", async () => {
    orgMemberRepo.findMembership.mockResolvedValueOnce(null);
    await expect(
      service.addWorkspaceMember("org-1", "ws-1", "OWNER", {
        userId: "00000000-0000-4000-8000-000000000001",
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("blocks ADMIN from assigning OWNER role at workspace scope with 403 Forbidden", async () => {
    await expect(
      service.addWorkspaceMember("org-1", "ws-1", "ADMIN", {
        userId: "00000000-0000-4000-8000-000000000001",
        roleKey: "OWNER",
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});
