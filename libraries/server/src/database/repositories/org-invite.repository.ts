import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";
import { ROLE_PUBLIC_SELECT, type RoleRecord } from "./role.repository.js";

export const ORG_INVITE_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  email: true,
  roleId: true,
  invitedByUserId: true,
  expiresAt: true,
  acceptedAt: true,
  revokedAt: true,
  createdAt: true,
  role: { select: ROLE_PUBLIC_SELECT },
  workspace: {
    select: {
      id: true,
      name: true,
      slug: true,
    },
  },
} as const;

export interface PublicOrgInvite {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  email: string;
  roleId: string;
  invitedByUserId: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  role: RoleRecord;
  workspace: { id: string; name: string; slug: string } | null;
}

export interface OrgInviteWithOrganization extends PublicOrgInvite {
  organization: {
    id: string;
    name: string;
    slug: string;
    deletedAt: Date | null;
  };
}

@Injectable()
export class OrgInviteRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    input: {
      organizationId: string;
      workspaceId?: string | null;
      email: string;
      roleId: string;
      tokenHash: string;
      invitedByUserId: string;
      expiresAt: Date;
    },
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<PublicOrgInvite> {
    return tx.orgInvite.create({
      data: {
        id: generatePrefixedId("ogi"),
        organizationId: input.organizationId,
        workspaceId: input.workspaceId ?? null,
        email: input.email,
        roleId: input.roleId,
        tokenHash: input.tokenHash,
        invitedByUserId: input.invitedByUserId,
        expiresAt: input.expiresAt,
      },
      select: ORG_INVITE_PUBLIC_SELECT,
    });
  }

  async listPendingByOrganization(organizationId: string): Promise<PublicOrgInvite[]> {
    return this.prisma.orgInvite.findMany({
      where: {
        organizationId,
        acceptedAt: null,
        revokedAt: null,
      },
      select: ORG_INVITE_PUBLIC_SELECT,
      orderBy: { createdAt: "desc" },
    });
  }

  async countPendingUnexpiredByOrganization(
    organizationId: string,
    now = new Date(),
  ): Promise<number> {
    return this.prisma.orgInvite.count({
      where: {
        organizationId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
    });
  }

  async findByTokenHash(tokenHash: string): Promise<OrgInviteWithOrganization | null> {
    return this.prisma.orgInvite.findUnique({
      where: { tokenHash },
      select: {
        ...ORG_INVITE_PUBLIC_SELECT,
        organization: {
          select: {
            id: true,
            name: true,
            slug: true,
            deletedAt: true,
          },
        },
      },
    });
  }

  async findPendingByIdInOrg(
    organizationId: string,
    inviteId: string,
  ): Promise<PublicOrgInvite | null> {
    return this.prisma.orgInvite.findFirst({
      where: {
        id: inviteId,
        organizationId,
        acceptedAt: null,
        revokedAt: null,
      },
      select: ORG_INVITE_PUBLIC_SELECT,
    });
  }

  async revokeById(organizationId: string, inviteId: string): Promise<boolean> {
    const result = await this.prisma.orgInvite.updateMany({
      where: {
        id: inviteId,
        organizationId,
        acceptedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
    return result.count > 0;
  }

  async acceptInviteAtomic(input: {
    inviteId: string;
    organizationId: string;
    userId: string;
    roleId: string;
    targetWorkspaceId: string | null;
  }): Promise<{ organizationId: string; workspaceId: string | null }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.orgMember.upsert({
        where: {
          organizationId_userId: {
            organizationId: input.organizationId,
            userId: input.userId,
          },
        },
        update: {},
        create: {
          id: generatePrefixedId("om"),
          organizationId: input.organizationId,
          userId: input.userId,
          roleId: input.roleId,
        },
        select: { id: true },
      });

      if (input.targetWorkspaceId) {
        await tx.workspaceMember.upsert({
          where: {
            workspaceId_userId: {
              workspaceId: input.targetWorkspaceId,
              userId: input.userId,
            },
          },
          update: {},
          create: {
            id: generatePrefixedId("wm"),
            workspaceId: input.targetWorkspaceId,
            userId: input.userId,
            roleId: null,
          },
          select: { id: true },
        });
      }

      await tx.orgInvite.update({
        where: { id: input.inviteId },
        data: { acceptedAt: new Date() },
        select: { id: true },
      });

      return {
        organizationId: input.organizationId,
        workspaceId: input.targetWorkspaceId,
      };
    });
  }
}
