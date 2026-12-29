import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";
import { ROLE_PUBLIC_SELECT, type RoleRecord } from "./role.repository.js";
import { USER_PUBLIC_SELECT, type PublicUser } from "./user.repository.js";
import {
  ORGANIZATION_CONTEXT_SELECT,
  type OrganizationContextRecord,
} from "./organization.repository.js";

export interface OrgMemberWithRole {
  id: string;
  organizationId: string;
  userId: string;
  role: RoleRecord;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrgMemberWithUserAndRole extends OrgMemberWithRole {
  user: PublicUser;
}

export interface OrgMembershipContextRecord {
  organization: OrganizationContextRecord;
  role: RoleRecord;
}

@Injectable()
export class OrgMemberRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findMembership(
    organizationId: string,
    userId: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<OrgMemberWithRole | null> {
    return tx.orgMember.findUnique({
      where: {
        organizationId_userId: { organizationId, userId },
      },
      select: {
        id: true,
        organizationId: true,
        userId: true,
        role: { select: ROLE_PUBLIC_SELECT },
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async findActiveContext(
    organizationId: string,
    userId: string,
  ): Promise<OrgMembershipContextRecord | null> {
    const row = await this.prisma.orgMember.findFirst({
      where: {
        organizationId,
        userId,
        organization: { deletedAt: null },
      },
      select: {
        organization: { select: ORGANIZATION_CONTEXT_SELECT },
        role: { select: ROLE_PUBLIC_SELECT },
      },
    });

    return row ?? null;
  }

  async listByOrganization(organizationId: string): Promise<OrgMemberWithUserAndRole[]> {
    return this.prisma.orgMember.findMany({
      where: {
        organizationId,
        user: { deletedAt: null },
      },
      select: {
        id: true,
        organizationId: true,
        userId: true,
        role: { select: ROLE_PUBLIC_SELECT },
        user: { select: USER_PUBLIC_SELECT },
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "asc" },
    });
  }

  async hasAnyOwnerRole(userId: string): Promise<boolean> {
    const count = await this.prisma.orgMember.count({
      where: {
        userId,
        role: { key: "OWNER", isSystem: true, organizationId: null },
        organization: { deletedAt: null },
      },
    });
    return count > 0;
  }

  async countOwners(organizationId: string): Promise<number> {
    return this.prisma.orgMember.count({
      where: {
        organizationId,
        role: { key: "OWNER", isSystem: true, organizationId: null },
        user: { deletedAt: null },
      },
    });
  }

  async countActiveByOrganization(organizationId: string): Promise<number> {
    return this.prisma.orgMember.count({
      where: {
        organizationId,
        user: { deletedAt: null },
      },
    });
  }

  async hasActiveMemberEmail(organizationId: string, email: string): Promise<boolean> {
    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      return false;
    }
    const count = await this.prisma.orgMember.count({
      where: {
        organizationId,
        user: {
          deletedAt: null,
          email: { equals: normalized, mode: "insensitive" },
        },
      },
    });
    return count > 0;
  }

  async create(
    input: {
      organizationId: string;
      userId: string;
      roleId: string;
    },
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<OrgMemberWithRole> {
    return tx.orgMember.create({
      data: {
        id: generatePrefixedId("om"),
        organizationId: input.organizationId,
        userId: input.userId,
        roleId: input.roleId,
      },
      select: {
        id: true,
        organizationId: true,
        userId: true,
        role: { select: ROLE_PUBLIC_SELECT },
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async updateRole(
    organizationId: string,
    userId: string,
    roleId: string,
  ): Promise<OrgMemberWithUserAndRole> {
    return this.prisma.orgMember.update({
      where: {
        organizationId_userId: { organizationId, userId },
      },
      data: { roleId },
      select: {
        id: true,
        organizationId: true,
        userId: true,
        role: { select: ROLE_PUBLIC_SELECT },
        user: { select: USER_PUBLIC_SELECT },
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async removeMemberAndWorkspaceMembers(organizationId: string, userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.workspaceMember.deleteMany({
        where: {
          userId,
          workspace: { organizationId },
        },
      });

      await tx.orgMember.delete({
        where: {
          organizationId_userId: { organizationId, userId },
        },
        select: { id: true },
      });
    });
  }
}
