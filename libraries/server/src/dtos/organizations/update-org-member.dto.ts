import { IsIn } from "class-validator";
import { SYSTEM_ROLE_KEYS, type SystemRoleKey } from "../../domains/rbac/rbac.constants.js";

export class UpdateOrgMemberRoleDto {
  @IsIn(SYSTEM_ROLE_KEYS, {
    message: `roleKey must be one of: ${SYSTEM_ROLE_KEYS.join(", ")}.`,
  })
  roleKey!: SystemRoleKey;
}
