import { IsIn, IsOptional, IsUUID } from "class-validator";
import { SYSTEM_ROLE_KEYS, type SystemRoleKey } from "../../domains/rbac/rbac.constants.js";

export class AddWorkspaceMemberDto {
  @IsUUID("4", { message: "userId must be a valid UUID." })
  userId!: string;

  @IsOptional()
  @IsIn(SYSTEM_ROLE_KEYS, {
    message: `roleKey must be one of: ${SYSTEM_ROLE_KEYS.join(", ")}.`,
  })
  roleKey?: SystemRoleKey;
}
