import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService } from "../prisma.service.js";
import type { SystemRoleDefinition } from "../../domains/rbac/rbac.constants.js";

export interface RoleRecord {
  id: string;
  organizationId: string | null;
  key: string;
  displayName: string;
  description: string | null;
  permissions: string[];
  isSystem: boolean;
}

export const ROLE_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  key: true,
  displayName: true,
  description: true,
  permissions: true,
  isSystem: true,
} as const;

@Injectable()
export class RoleRepository {
  constructor(private readonly prisma: PrismaService) {}

  async upsertSystemRole(definition: SystemRoleDefinition): Promise<RoleRecord> {
    const existing = await this.prisma.role.findFirst({
      where: { organizationId: null, key: definition.key },
      select: { id: true },
    });

    if (existing) {
      return this.prisma.role.update({
        where: { id: existing.id },
        data: {
          displayName: definition.displayName,
          description: definition.description,
          permissions: [...definition.permissions],
          isSystem: definition.isSystem,
        },
        select: ROLE_PUBLIC_SELECT,
      });
    }

    return this.prisma.role.create({
      data: {
        id: generatePrefixedId("rol"),
        organizationId: null,
        key: definition.key,
        displayName: definition.displayName,
        description: definition.description,
        permissions: [...definition.permissions],
        isSystem: definition.isSystem,
      },
      select: ROLE_PUBLIC_SELECT,
    });
  }

  async findByKey(key: string, organizationId?: string | null): Promise<RoleRecord | null> {
    if (organizationId) {
      const candidates = await this.prisma.role.findMany({
        where: {
          key,
          OR: [{ organizationId }, { organizationId: null }],
        },
        select: ROLE_PUBLIC_SELECT,
      });
      return (
        candidates.find((row) => row.organizationId === organizationId) ??
        candidates.find((row) => row.organizationId === null) ??
        null
      );
    }

    return this.prisma.role.findFirst({
      where: { organizationId: null, key },
      select: ROLE_PUBLIC_SELECT,
    });
  }

  async findAll(organizationId?: string | null): Promise<RoleRecord[]> {
    return this.prisma.role.findMany({
      where: organizationId
        ? { OR: [{ organizationId }, { organizationId: null }] }
        : { organizationId: null },
      select: ROLE_PUBLIC_SELECT,
      orderBy: { key: "asc" },
    });
  }

  async listSystemRoles(): Promise<RoleRecord[]> {
    return this.prisma.role.findMany({
      where: { isSystem: true, organizationId: null },
      select: ROLE_PUBLIC_SELECT,
      orderBy: { key: "asc" },
    });
  }
}
