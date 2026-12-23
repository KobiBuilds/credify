import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";
import { ROLE_PUBLIC_SELECT, type RoleRecord } from "./role.repository.js";

export const WORKSPACE_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  name: true,
  slug: true,
  isDefault: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface WorkspaceRecord {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkspaceWithOptionalMemberRole extends WorkspaceRecord {
  memberRole: RoleRecord | null;
}

@Injectable()
export class WorkspaceRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listVisibleForUser(
    organizationId: string,
    userId: string,
    isOrgAdmin: boolean,
  ): Promise<WorkspaceWithOptionalMemberRole[]> {
    if (isOrgAdmin) {
      const workspaces = await this.prisma.workspace.findMany({
        where: { organizationId, deletedAt: null },
        select: WORKSPACE_PUBLIC_SELECT,
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
      });
      return workspaces.map((ws) => ({ ...ws, memberRole: null }));
    }

    const memberships = await this.prisma.workspaceMember.findMany({
      where: {
        userId,
        workspace: {
          organizationId,
          deletedAt: null,
        },
      },
      select: {
        role: { select: ROLE_PUBLIC_SELECT },
        workspace: { select: WORKSPACE_PUBLIC_SELECT },
      },
      orderBy: [{ workspace: { isDefault: "desc" } }, { createdAt: "asc" }],
    });

    return memberships.map((m) => ({
      ...m.workspace,
      memberRole: m.role,
    }));
  }

  async findActiveByIdInOrg(
    organizationId: string,
    workspaceId: string,
  ): Promise<WorkspaceRecord | null> {
    return this.prisma.workspace.findFirst({
      where: {
        id: workspaceId,
        organizationId,
        deletedAt: null,
      },
      select: WORKSPACE_PUBLIC_SELECT,
    });
  }

  async findActiveBySlugInOrg(
    organizationId: string,
    slug: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<{ id: string } | null> {
    return tx.workspace.findFirst({
      where: {
        organizationId,
        slug,
        deletedAt: null,
      },
      select: { id: true },
    });
  }

  async findDefaultInOrg(
    organizationId: string,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<WorkspaceRecord | null> {
    const defaultWs = await tx.workspace.findFirst({
      where: {
        organizationId,
        isDefault: true,
        deletedAt: null,
      },
      select: WORKSPACE_PUBLIC_SELECT,
    });

    if (defaultWs) {
      return defaultWs;
    }

    return tx.workspace.findFirst({
      where: {
        organizationId,
        deletedAt: null,
      },
      select: WORKSPACE_PUBLIC_SELECT,
      orderBy: { createdAt: "asc" },
    });
  }

  async countActiveInOrg(organizationId: string): Promise<number> {
    return this.prisma.workspace.count({
      where: { organizationId, deletedAt: null },
    });
  }

  async create(
    input: {
      id?: string;
      organizationId: string;
      name: string;
      slug: string;
      isDefault?: boolean;
    },
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<WorkspaceRecord> {
    return tx.workspace.create({
      data: {
        id: input.id ?? generatePrefixedId("ws"),
        organizationId: input.organizationId,
        name: input.name,
        slug: input.slug,
        isDefault: input.isDefault ?? false,
      },
      select: WORKSPACE_PUBLIC_SELECT,
    });
  }

  async update(
    organizationId: string,
    workspaceId: string,
    data: { name?: string; slug?: string },
  ): Promise<WorkspaceRecord> {
    return this.prisma.workspace.update({
      where: { id: workspaceId, organizationId, deletedAt: null },
      data,
      select: WORKSPACE_PUBLIC_SELECT,
    });
  }

  async softDeleteAndPromoteDefaultIfNeeded(
    organizationId: string,
    workspaceId: string,
    wasDefault: boolean,
  ): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.workspace.update({
        where: { id: workspaceId, organizationId, deletedAt: null },
        data: { deletedAt: now, isDefault: false },
        select: { id: true },
      });

      if (wasDefault) {
        const replacement = await tx.workspace.findFirst({
          where: {
            organizationId,
            deletedAt: null,
            id: { not: workspaceId },
          },
          select: { id: true },
          orderBy: { createdAt: "asc" },
        });

        if (replacement) {
          await tx.workspace.update({
            where: { id: replacement.id },
            data: { isDefault: true },
            select: { id: true },
          });
        }
      }
    });
  }
}
