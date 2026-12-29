import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
} from "@nestjs/common";
import { RoleRepository, type RoleRecord } from "../../database/repositories/role.repository.js";
import {
  SYSTEM_ROLE_KEYS,
  SYSTEM_ROLES,
  isSystemRoleKey,
  type Permission,
} from "./rbac.constants.js";

@Injectable()
export class RolesService implements OnModuleInit {
  private readonly logger = new Logger(RolesService.name);

  constructor(private readonly roleRepository: RoleRepository) {}

  async onModuleInit(): Promise<void> {
    if (!process.env.DATABASE_URL) {
      return;
    }

    try {
      await this.ensureSystemRoles();
    } catch (err) {
      this.logger.warn(
        `Skipped automatic system role sync on module init: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async ensureSystemRoles(): Promise<RoleRecord[]> {
    const roles: RoleRecord[] = [];
    for (const key of SYSTEM_ROLE_KEYS) {
      roles.push(await this.roleRepository.upsertSystemRole(SYSTEM_ROLES[key]));
    }
    return roles;
  }

  async getRequiredRoleByKey(roleKey: string, organizationId?: string | null): Promise<RoleRecord> {
    const existing = await this.roleRepository.findByKey(roleKey, organizationId);
    if (existing) {
      return existing;
    }

    if (isSystemRoleKey(roleKey)) {
      return this.roleRepository.upsertSystemRole(SYSTEM_ROLES[roleKey]);
    }

    throw new BadRequestException(`Unknown role key "${roleKey}".`);
  }

  hasPermission(permissions: readonly string[], required: Permission): boolean {
    return permissions.includes(required);
  }

  assertCanManageTargetRole(
    actorPermissions: readonly string[],
    targetRolePermissions: readonly string[],
    targetRoleKey: string,
    isTargetSystemOwner: boolean = targetRoleKey === "OWNER",
  ): void {
    const hasManagePermission =
      actorPermissions.includes("org:delete") ||
      actorPermissions.includes("org:members:manage") ||
      actorPermissions.includes("org:invites:manage") ||
      actorPermissions.includes("workspace:members:manage");

    if (!hasManagePermission) {
      throw new ForbiddenException("Insufficient permissions to manage organization roles.");
    }

    if (actorPermissions.includes("org:delete")) {
      return;
    }

    if (isTargetSystemOwner) {
      throw new ForbiddenException(
        "Only actors holding org:delete permission can assign, modify, or remove the system OWNER role.",
      );
    }

    const actorPermSet = new Set(actorPermissions);
    for (const targetPerm of targetRolePermissions) {
      if (!actorPermSet.has(targetPerm)) {
        throw new ForbiddenException(
          `Cannot assign or modify role "${targetRoleKey}" because it grants permission "${targetPerm}" that you do not hold.`,
        );
      }
    }
  }
}
