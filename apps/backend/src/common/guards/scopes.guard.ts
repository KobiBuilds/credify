import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { ApiKeyScope } from "@credify/helpers";
import { API_KEY_SCOPE_TO_PERMISSION } from "@credify/server";
import { REQUIRED_SCOPES_KEY } from "../decorators/scopes.decorator.js";
import type { AuthenticatedRequest } from "../types/request-context.js";

@Injectable()
export class ScopesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredScopes = this.reflector.getAllAndOverride<ApiKeyScope[] | undefined>(
      REQUIRED_SCOPES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredScopes || requiredScopes.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();

    if (req.authKind === "api-key") {
      const granted = new Set<string>(req.apiKey?.scopes ?? []);
      const missing = requiredScopes.filter((scope) => !granted.has(scope));
      if (missing.length > 0) {
        throw new ForbiddenException(`API key lacks required scope(s): ${missing.join(", ")}.`);
      }
      return true;
    }

    const workspacePerms = new Set<string>(req.workspaceContext?.permissions ?? []);
    const missingPerms = requiredScopes
      .map((scope) => API_KEY_SCOPE_TO_PERMISSION[scope])
      .filter((perm) => !workspacePerms.has(perm));

    if (missingPerms.length > 0) {
      throw new ForbiddenException(
        `Missing required workspace permission(s): ${missingPerms.join(", ")}.`,
      );
    }

    return true;
  }
}
