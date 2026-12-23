import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { isPrefixedId } from "@credify/helpers";
import { WorkspacesService } from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

@Injectable()
export class WorkspaceContextGuard implements CanActivate {
  constructor(private readonly workspacesService: WorkspacesService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.user) {
      throw new UnauthorizedException("Authentication is required.");
    }
    if (!req.orgContext) {
      throw new ForbiddenException("Organization context is required.");
    }

    const rawHeader = req.headers["x-credify-workspace"];
    const workspaceId = typeof rawHeader === "string" ? rawHeader.trim() : "";

    if (!workspaceId || !isPrefixedId(workspaceId, "ws")) {
      throw new BadRequestException("Header x-credify-workspace must be a valid ws_* entity ID.");
    }

    req.workspaceContext = await this.workspacesService.resolveWorkspaceContext(
      req.orgContext.organization.id,
      workspaceId,
      req.user.id,
      req.orgContext.role.key,
      req.orgContext.permissions,
    );
    return true;
  }
}
