import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { SystemRoleKey } from "@credify/server";
import { WORKSPACE_ROLES_KEY } from "../decorators/auth.decorators.js";
import type { AuthenticatedRequest } from "../types/request-context.js";

@Injectable()
export class WorkspaceRolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<SystemRoleKey[] | undefined>(
      WORKSPACE_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const wsContext = req.workspaceContext;
    if (!wsContext) {
      throw new ForbiddenException("Workspace context is missing.");
    }

    if (!requiredRoles.includes(wsContext.effectiveRoleKey as SystemRoleKey)) {
      throw new ForbiddenException("Insufficient workspace role for this operation.");
    }

    return true;
  }
}
