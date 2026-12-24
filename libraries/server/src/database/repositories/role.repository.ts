import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService } from "../prisma.service.js";
import type { SystemRoleDefinition } from "../../domains/rbac/rbac.constants.js";

export interface RoleRecord {
  id: string;
  key: string;
  displayName: string;
  description: string | null;
  permissions: string[];
  isSystem: boolean;
}

export const ROLE_PUBLIC_SELECT = {
  id: true,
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
    return this.prisma.role.upsert({
      where: { key: definition.key },
      update: {
        displayName: definition.displayName,
        description: definition.description,
        permissions: [...definition.permissions],
        isSystem: definition.isSystem,
      },
      create: {
        id: generatePrefixedId("rol"),
        key: definition.key,
        displayName: definition.displayName,
        description: definition.description,
        permissions: [...definition.permissions],
        isSystem: definition.isSystem,
      },
      select: ROLE_PUBLIC_SELECT,
    });
  }

  async findByKey(key: string): Promise<RoleRecord | null> {
    return this.prisma.role.findUnique({
      where: { key },
      select: ROLE_PUBLIC_SELECT,
    });
  }

  async findAll(): Promise<RoleRecord[]> {
    return this.prisma.role.findMany({
      select: ROLE_PUBLIC_SELECT,
      orderBy: { key: "asc" },
    });
  }

  async listSystemRoles(): Promise<RoleRecord[]> {
    return this.prisma.role.findMany({
      where: { isSystem: true },
      select: ROLE_PUBLIC_SELECT,
      orderBy: { key: "asc" },
    });
  }
}
