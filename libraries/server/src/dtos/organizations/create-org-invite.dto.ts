import { IsEmail, IsIn, IsOptional } from "class-validator";
import { SYSTEM_ROLE_KEYS, type SystemRoleKey } from "../../domains/rbac/rbac.constants.js";
import { IsEntityId } from "../common/is-entity-id.decorator.js";

export class CreateOrgInviteDto {
  @IsEmail({}, { message: "A valid email address is required." })
  email!: string;

  @IsIn(SYSTEM_ROLE_KEYS, {
    message: `roleKey must be one of: ${SYSTEM_ROLE_KEYS.join(", ")}.`,
  })
  roleKey!: SystemRoleKey;

  @IsOptional()
  @IsEntityId("ws")
  workspaceId?: string;
}
