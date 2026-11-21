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

  async getRequiredRoleByKey(roleKey: string): Promise<RoleRecord> {
    const existing = await this.roleRepository.findByKey(roleKey);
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
    actorRoleKey: string,
    targetCurrentRoleKey: string | null,
    targetNewRoleKey?: string,
  ): void {
    if (actorRoleKey === "OWNER") {
      return;
    }

    if (actorRoleKey === "ADMIN") {
      if (targetCurrentRoleKey === "OWNER") {
        throw new ForbiddenException("Admins cannot modify or remove an organization OWNER.");
      }
      if (targetNewRoleKey === "OWNER") {
        throw new ForbiddenException("Admins cannot assign or invite the OWNER role.");
      }
      return;
    }

    throw new ForbiddenException("Insufficient permissions to manage organization roles.");
  }
}
