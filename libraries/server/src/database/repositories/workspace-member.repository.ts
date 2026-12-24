import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";
import { ROLE_PUBLIC_SELECT, type RoleRecord } from "./role.repository.js";
import { USER_PUBLIC_SELECT, type PublicUser } from "./user.repository.js";

export interface WorkspaceMemberRecord {
  id: string;
  workspaceId: string;
  userId: string;
  role: RoleRecord | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkspaceMemberWithUser extends WorkspaceMemberRecord {
  user: PublicUser;
}

@Injectable()
export class WorkspaceMemberRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findMembership(workspaceId: string, userId: string): Promise<WorkspaceMemberRecord | null> {
    return this.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId },
      },
      select: {
        id: true,
        workspaceId: true,
        userId: true,
        role: { select: ROLE_PUBLIC_SELECT },
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async listByWorkspace(workspaceId: string): Promise<WorkspaceMemberWithUser[]> {
    return this.prisma.workspaceMember.findMany({
      where: {
        workspaceId,
        user: { deletedAt: null },
      },
      select: {
        id: true,
        workspaceId: true,
        userId: true,
        role: { select: ROLE_PUBLIC_SELECT },
        user: { select: USER_PUBLIC_SELECT },
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "asc" },
    });
  }

  async upsertMember(
    input: {
      workspaceId: string;
      userId: string;
      roleId: string | null;
    },
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<WorkspaceMemberWithUser> {
    return tx.workspaceMember.upsert({
      where: {
        workspaceId_userId: {
          workspaceId: input.workspaceId,
          userId: input.userId,
        },
      },
      update: { roleId: input.roleId },
      create: {
        id: generatePrefixedId("wm"),
        workspaceId: input.workspaceId,
        userId: input.userId,
        roleId: input.roleId,
      },
      select: {
        id: true,
        workspaceId: true,
        userId: true,
        role: { select: ROLE_PUBLIC_SELECT },
        user: { select: USER_PUBLIC_SELECT },
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async removeMember(workspaceId: string, userId: string): Promise<boolean> {
    const result = await this.prisma.workspaceMember.deleteMany({
      where: { workspaceId, userId },
    });
    return result.count > 0;
  }
}
