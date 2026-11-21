import { IsEmail, IsIn, IsOptional, IsUUID } from "class-validator";
import { SYSTEM_ROLE_KEYS, type SystemRoleKey } from "../../domains/rbac/rbac.constants.js";

export class CreateOrgInviteDto {
  @IsEmail({}, { message: "A valid email address is required." })
  email!: string;

  @IsIn(SYSTEM_ROLE_KEYS, {
    message: `roleKey must be one of: ${SYSTEM_ROLE_KEYS.join(", ")}.`,
  })
  roleKey!: SystemRoleKey;

  @IsOptional()
  @IsUUID("4", { message: "workspaceId must be a valid UUID." })
  workspaceId?: string;
}
